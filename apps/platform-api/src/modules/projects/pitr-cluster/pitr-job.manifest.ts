import { PitrClusterSettings } from './pitr-cluster.config';

/**
 * The restore Job: one pod on the reused scratch volume that
 *  1. wipes whatever a previous run left on the volume,
 *  2. restores ONE barman base backup (chosen by the API, taken before the target),
 *  3. writes its own minimal postgresql.conf (the backup carries CNPG's, which
 *     points at certificates and an archive command this pod does not have),
 *  4. replays archived WAL up to `recovery_target_time` and promotes,
 *  5. serves the result on port 5432 until the API has dumped the project
 *     database and deletes the Job; on SIGTERM it stops and wipes the volume.
 *
 * Every value that reaches the script is validated here and passed as an
 * environment variable; nothing from a request is interpolated into shell.
 */

export const PITR_RUN_LABEL = 'basefyio.io/pitr-run';
export const PITR_APP_LABEL = 'app';
export const PITR_APP_VALUE = 'pitr-restore';

/** CNPG operand images run PostgreSQL as uid/gid 26. */
const POSTGRES_UID = 26;

/** Settings recovery refuses to start below the primary's value (hot standby checks). */
export const MIRRORED_SETTINGS = [
  'max_connections',
  'max_worker_processes',
  'max_wal_senders',
  'max_prepared_transactions',
  'max_locks_per_transaction',
] as const;

export function restoreJobName(runId: string): string {
  if (!/^[0-9a-f]{8}$/.test(runId)) throw new Error(`invalid run id ${runId}`);
  return `pitr-${runId}`;
}

/** barman backup ids are the backup's start time, `YYYYMMDDTHHMMSS`. */
export function isBarmanBackupId(id: string): boolean {
  return /^\d{8}T\d{6}$/.test(id);
}

/** Postgres rejects the ISO 8601 "T"/"Z" form in recovery_target_time. */
export function recoveryTargetLiteral(target: Date): string {
  return target.toISOString().replace('T', ' ').replace('Z', '+00');
}

/**
 * Keep only values safe to write into postgresql.conf: integers for the
 * mirrored settings, a plain library list for shared_preload_libraries.
 */
export function sanitizePrimarySettings(rows: { name: string; setting: string }[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const { name, setting } of rows) {
    if ((MIRRORED_SETTINGS as readonly string[]).includes(name) && /^\d{1,7}$/.test(setting)) out[name] = setting;
    if (name === 'shared_preload_libraries' && /^[a-z0-9_, ]{0,200}$/.test(setting)) out[name] = setting.trim();
  }
  return out;
}

export const RESTORE_SCRIPT = String.raw`set -eu
D=/scratch/data
echo "pitr: run $RUN_ID, backup $BACKUP_ID, target $TARGET_TIME"
# A previous run that died keeps its copy on the reused volume; never start on top of it.
rm -rf "$D"
mkdir -p "$D"
barman-cloud-restore --endpoint-url "$ARCHIVE_ENDPOINT" "s3://$ARCHIVE_BUCKET/" "$ARCHIVE_SERVER" "$BACKUP_ID" "$D"
chmod 700 "$D"
mkdir -p "$D/pg_wal"
# CNPG's own configuration points at /controller (certificates, wal-archive); replace it.
rm -f "$D/postgresql.auto.conf" "$D/custom.conf" "$D/override.conf" "$D/recovery.signal" "$D/standby.signal"
cat > "$D/postgresql.conf" <<EOF
listen_addresses = '*'
port = 5432
unix_socket_directories = '/tmp'
hba_file = '$D/pg_hba.conf'
ident_file = '$D/pg_ident.conf'
ssl = off
shared_buffers = '256MB'
max_connections = $MAX_CONNECTIONS
max_worker_processes = $MAX_WORKER_PROCESSES
max_wal_senders = $MAX_WAL_SENDERS
max_prepared_transactions = $MAX_PREPARED_TRANSACTIONS
max_locks_per_transaction = $MAX_LOCKS_PER_TRANSACTION
shared_preload_libraries = '$SHARED_PRELOAD_LIBRARIES'
dynamic_shared_memory_type = posix
logging_collector = off
log_min_messages = warning
# Never archive anything: this copy must not write into the live archive.
archive_mode = off
restore_command = 'barman-cloud-wal-restore --endpoint-url $ARCHIVE_ENDPOINT s3://$ARCHIVE_BUCKET/ $ARCHIVE_SERVER %f %p'
recovery_target_time = '$TARGET_TIME'
recovery_target_action = 'promote'
EOF
: > "$D/pg_ident.conf"
# Local socket for the readiness probe; the platform role over the network
# (md5 also accepts SCRAM hashes). The NetworkPolicy admits the API pods only.
printf 'local all all trust\nhost all %s 0.0.0.0/0 md5\nhost all %s ::/0 md5\n' "$DB_USER" "$DB_USER" > "$D/pg_hba.conf"
touch "$D/recovery.signal"
postgres -D "$D" &
PID=$!
cleanup() { kill -INT "$PID" 2>/dev/null || true; wait "$PID" 2>/dev/null || true; rm -rf "$D"; }
trap 'cleanup; exit 0' TERM INT
set +e
wait "$PID"
rc=$?
rm -rf "$D"
echo "pitr: postgres exited with $rc"
exit "$rc"
`;

export const READINESS_SCRIPT = String.raw`psql -h /tmp -U "$DB_USER" -d postgres -tAc "select pg_is_in_recovery()" 2>/dev/null | grep -qx f`;

export interface RestoreJobInput {
  runId: string;
  projectId: string;
  backupId: string;
  target: Date;
  primarySettings: Record<string, string>;
  createdAt: Date;
}

export function buildRestoreJob(s: PitrClusterSettings, input: RestoreJobInput) {
  const name = restoreJobName(input.runId);
  if (!isBarmanBackupId(input.backupId)) throw new Error(`invalid barman backup id ${input.backupId}`);
  if (!s.jobImage) throw new Error('PITR_JOB_IMAGE is not set');
  if (!/^[a-z0-9_]{1,63}$/.test(s.dbUser)) throw new Error('invalid recovery login name');
  const ps = input.primarySettings;
  const activeDeadlineSeconds = Math.ceil(s.recoveryWaitMs / 1000) + 3600;
  const env = (k: string, v: string) => ({ name: k, value: v });
  const fromArchiveSecret = (envName: string, key: string) => ({
    name: envName,
    valueFrom: { secretKeyRef: { name: s.archiveSecret, key } },
  });
  const labels = {
    [PITR_APP_LABEL]: PITR_APP_VALUE,
    [PITR_RUN_LABEL]: input.runId,
    'app.kubernetes.io/managed-by': 'basefyio-platform-api',
  };

  return {
    apiVersion: 'batch/v1',
    kind: 'Job',
    metadata: {
      name,
      namespace: s.namespace,
      labels,
      annotations: {
        'basefyio.io/pitr-project': input.projectId,
        'basefyio.io/pitr-target-time': input.target.toISOString(),
        'basefyio.io/pitr-backup-id': input.backupId,
        'basefyio.io/pitr-created-at': input.createdAt.toISOString(),
      },
    },
    spec: {
      // One attempt: a recovery that failed once fails the same way again.
      backoffLimit: 0,
      activeDeadlineSeconds,
      ttlSecondsAfterFinished: 6 * 3600,
      template: {
        metadata: { labels },
        spec: {
          restartPolicy: 'Never',
          automountServiceAccountToken: false,
          enableServiceLinks: false,
          terminationGracePeriodSeconds: 120,
          securityContext: {
            runAsUser: POSTGRES_UID,
            runAsGroup: POSTGRES_UID,
            fsGroup: POSTGRES_UID,
            runAsNonRoot: true,
            seccompProfile: { type: 'RuntimeDefault' },
          },
          // Same rule as every basefyio workload: off the two small nfyio workers.
          affinity: {
            nodeAffinity: {
              requiredDuringSchedulingIgnoredDuringExecution: {
                nodeSelectorTerms: [
                  {
                    matchExpressions: [
                      {
                        key: 'kubernetes.io/hostname',
                        operator: 'NotIn',
                        values: ['nfyio-pool-workers-worker1', 'nfyio-pool-workers-worker2'],
                      },
                    ],
                  },
                ],
              },
            },
          },
          containers: [
            {
              name: 'recover',
              image: s.jobImage,
              imagePullPolicy: 'IfNotPresent',
              command: ['/bin/sh', '-c', RESTORE_SCRIPT],
              ports: [{ name: 'postgres', containerPort: 5432 }],
              env: [
                env('RUN_ID', input.runId),
                env('BACKUP_ID', input.backupId),
                env('TARGET_TIME', recoveryTargetLiteral(input.target)),
                env('ARCHIVE_ENDPOINT', s.archiveEndpoint),
                env('ARCHIVE_BUCKET', s.archiveBucket),
                env('ARCHIVE_SERVER', s.archiveServer),
                env('DB_USER', s.dbUser),
                env('AWS_DEFAULT_REGION', 'us-east-1'),
                env('MAX_CONNECTIONS', ps.max_connections ?? '300'),
                env('MAX_WORKER_PROCESSES', ps.max_worker_processes ?? '32'),
                env('MAX_WAL_SENDERS', ps.max_wal_senders ?? '10'),
                env('MAX_PREPARED_TRANSACTIONS', ps.max_prepared_transactions ?? '0'),
                env('MAX_LOCKS_PER_TRANSACTION', ps.max_locks_per_transaction ?? '64'),
                env('SHARED_PRELOAD_LIBRARIES', ps.shared_preload_libraries ?? ''),
                // barman-cloud reads the standard AWS variables; the Secret keeps basefyio names.
                fromArchiveSecret('AWS_ACCESS_KEY_ID', 'PITR_ARCHIVE_ACCESS_KEY'),
                fromArchiveSecret('AWS_SECRET_ACCESS_KEY', 'PITR_ARCHIVE_SECRET_KEY'),
              ],
              resources: s.resources,
              readinessProbe: {
                exec: { command: ['/bin/sh', '-c', READINESS_SCRIPT] },
                periodSeconds: 10,
                timeoutSeconds: 5,
                failureThreshold: 1,
              },
              securityContext: {
                allowPrivilegeEscalation: false,
                capabilities: { drop: ['ALL'] },
              },
              volumeMounts: [{ name: 'scratch', mountPath: '/scratch' }],
            },
          ],
          volumes: [{ name: 'scratch', persistentVolumeClaim: { claimName: s.scratchClaim } }],
        },
      },
    },
  };
}
