/**
 * Which point-in-time recovery driver this process uses, and the settings of
 * the Kubernetes one.
 *
 *  - `docker`: the compose host. A daily `pg_basebackup`, WAL shipped from a
 *    local spool, replay in a throwaway container (project-pitr.service.ts).
 *  - `cluster`: Kubernetes with `PITR_CLUSTER_MODE=on`. CloudNativePG already
 *    archives WAL and base backups of the whole server (barman). A restore
 *    runs ONE Kubernetes Job on a long-lived, reused volume: it restores the
 *    newest base backup before the target, replays the archived WAL up to the
 *    target and serves the result on a fixed Service. The API dumps the one
 *    project database out of it, then deletes the Job (pitr-cluster.service.ts).
 *  - `unavailable`: Kubernetes with the switch off (the default). The compose
 *    loops cannot work there (no spool, no Docker socket, CNPG refuses
 *    replication logins), so they do not run and restores are refused.
 *
 * Read on every call, so a ConfigMap change takes effect without a build.
 */
export type PitrDriver = 'docker' | 'cluster' | 'unavailable';

type Env = NodeJS.ProcessEnv;

const ON = /^(on|true|1|yes)$/i;

/**
 * True when this process runs in a Kubernetes pod. `PITR_PLATFORM` decides
 * when set (`kubernetes` or `docker`); otherwise the variable the kubelet
 * injects into every container gives it away. It is present even when the
 * pod mounts no service account token, so it is the reliable signal.
 */
export function onKubernetes(env: Env = process.env): boolean {
  const platform = (env.PITR_PLATFORM || '').trim().toLowerCase();
  if (platform === 'kubernetes' || platform === 'k8s') return true;
  if (platform === 'docker' || platform === 'compose') return false;
  return !!env.KUBERNETES_SERVICE_HOST;
}

/** The switch for the Kubernetes restore driver. Off unless set to `on`. */
export function pitrClusterSwitchOn(env: Env = process.env): boolean {
  return ON.test((env.PITR_CLUSTER_MODE || '').trim());
}

export function pitrDriver(env: Env = process.env): PitrDriver {
  if (!onKubernetes(env)) return 'docker';
  return pitrClusterSwitchOn(env) ? 'cluster' : 'unavailable';
}

const intFrom = (env: Env, name: string, fallback: number) => {
  const n = Number.parseInt(env[name] ?? '', 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

/** Kubernetes quantity like `500m`, `2`, `1Gi`; anything else falls back. */
const quantity = (env: Env, name: string, fallback: string) => {
  const v = (env[name] || '').trim();
  return /^[0-9]+(\.[0-9]+)?(m|Ki|Mi|Gi|Ti)?$/.test(v) ? v : fallback;
};

const dnsLabel = (env: Env, name: string, fallback: string) => {
  const v = (env[name] || '').trim();
  return /^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/.test(v) ? v : fallback;
};

export interface PitrClusterSettings {
  /** Namespace of the restore Job, its volume, Service and quota. */
  namespace: string;
  /** Reused volume the Job restores onto (created once by the cluster manifests). */
  scratchClaim: string;
  /** Size of that volume; a restore that would not fit is refused before it starts. */
  scratchGi: number;
  /** Fixed Service in front of the Job's pod; ready only once recovery has promoted. */
  serviceName: string;
  /** Operand image with PostgreSQL 16, the cluster's extensions and barman-cloud. Empty = not configured. */
  jobImage: string;
  /** Secret in `namespace` with PITR_ARCHIVE_ACCESS_KEY / PITR_ARCHIVE_SECRET_KEY of the read-only archive user. */
  archiveSecret: string;
  /** The barman object store: endpoint, bucket and server (folder) name. */
  archiveEndpoint: string;
  archiveBucket: string;
  archiveServer: string;
  retentionDays: number;
  resources: {
    requests: { cpu: string; memory: string };
    limits: { cpu: string; memory: string };
  };
  /** How long restoring the base and replaying WAL may take before the run gives up. */
  recoveryWaitMs: number;
  /** A restore Job older than this is deleted by the sweeper whatever its row says. */
  maxAgeMs: number;
  /** Login for the recovered server: the platform role, whose password is in the archive. */
  dbUser: string;
  dbPassword: string;
  /** How long the copy taken right before a restore (the rollback point) is kept. */
  rollbackRetentionDays: number;
}

/** Bucket that holds the continuous WAL archive and base backups when `PITR_ARCHIVE_BUCKET` is unset. */
export const DEFAULT_PITR_ARCHIVE_BUCKET = 'basefyio-pg-backups';

export function pitrClusterSettings(env: Env = process.env): PitrClusterSettings {
  const namespace = dnsLabel(env, 'PITR_CLUSTER_NAMESPACE', 'basefyio-restore');
  return {
    namespace,
    scratchClaim: dnsLabel(env, 'PITR_CLUSTER_SCRATCH_CLAIM', 'pitr-restore-scratch'),
    scratchGi: intFrom(env, 'PITR_CLUSTER_SCRATCH_GI', 120),
    serviceName: dnsLabel(env, 'PITR_CLUSTER_SERVICE', 'pitr-restore'),
    jobImage: (env.PITR_JOB_IMAGE || '').trim(),
    archiveSecret: dnsLabel(env, 'PITR_ARCHIVE_SECRET', 'pitr-archive-readonly'),
    archiveEndpoint: (env.PITR_ARCHIVE_ENDPOINT || 'http://minio.basefyio-data.svc.cluster.local:9000').trim(),
    archiveBucket: dnsLabel(env, 'PITR_ARCHIVE_BUCKET', DEFAULT_PITR_ARCHIVE_BUCKET),
    archiveServer: dnsLabel(env, 'PITR_ARCHIVE_SERVER', 'pg'),
    retentionDays: intFrom(env, 'PITR_ARCHIVE_RETENTION_DAYS', 7),
    resources: {
      requests: {
        cpu: quantity(env, 'PITR_JOB_CPU_REQUEST', '500m'),
        memory: quantity(env, 'PITR_JOB_MEMORY_REQUEST', '1Gi'),
      },
      limits: {
        cpu: quantity(env, 'PITR_JOB_CPU_LIMIT', '2'),
        memory: quantity(env, 'PITR_JOB_MEMORY_LIMIT', '3Gi'),
      },
    },
    recoveryWaitMs: intFrom(env, 'PITR_CLUSTER_RECOVERY_WAIT_MINUTES', 150) * 60_000,
    maxAgeMs: intFrom(env, 'PITR_CLUSTER_MAX_AGE_HOURS', 6) * 3_600_000,
    dbUser: env.PITR_CLUSTER_DB_USER || env.POSTGRES_USER || 'postgres',
    dbPassword: env.PITR_CLUSTER_DB_PASSWORD || env.POSTGRES_PASSWORD || '',
    rollbackRetentionDays: intFrom(env, 'PITR_ROLLBACK_RETENTION_DAYS', 7),
  };
}

/** `<service>.<namespace>.svc`, where the recovered server answers once promoted. */
export function recoveryHost(s: PitrClusterSettings): string {
  return `${s.serviceName}.${s.namespace}.svc`;
}
