import { onKubernetes, pitrClusterSettings, pitrDriver } from './pitr-cluster.config';
import {
  buildRestoreJob,
  recoveryTargetLiteral,
  restoreJobName,
  sanitizePrimarySettings,
} from './pitr-job.manifest';
import {
  backupIdsFromKeys,
  chooseBaseBackup,
  computeClusterWindow,
  parseBackupInfo,
  parseBarmanTime,
  targetOutsideWindow,
} from './pitr-cluster.window';
import { selectExpiredRollbackCopies, selectOrphanJobs, summarizeJob } from './pitr-cluster.sweep';
import { assertProjectDatabaseName, describeRecoveryFailure, jobState, mapKubeError } from './pitr-cluster.errors';
import { KubeApiError, KubeClient } from './kube-client';
import { PitrRestoreError } from '../pitr-restore-error';

const d = (iso: string) => new Date(iso);

describe('driver selection', () => {
  it('is docker off Kubernetes, unavailable on Kubernetes with the switch off, cluster with it on', () => {
    expect(pitrDriver({})).toBe('docker');
    expect(pitrDriver({ KUBERNETES_SERVICE_HOST: '10.0.0.1' })).toBe('unavailable');
    expect(pitrDriver({ KUBERNETES_SERVICE_HOST: '10.0.0.1', PITR_CLUSTER_MODE: 'on' })).toBe('cluster');
    expect(pitrDriver({ KUBERNETES_SERVICE_HOST: '10.0.0.1', PITR_CLUSTER_MODE: 'maybe' })).toBe('unavailable');
  });

  it('lets PITR_PLATFORM override the detection', () => {
    expect(onKubernetes({ PITR_PLATFORM: 'kubernetes' })).toBe(true);
    expect(onKubernetes({ PITR_PLATFORM: 'docker', KUBERNETES_SERVICE_HOST: 'x' })).toBe(false);
    // The switch alone never turns the Kubernetes driver on off a cluster.
    expect(pitrDriver({ PITR_CLUSTER_MODE: 'on' })).toBe('docker');
  });

  it('falls back to safe defaults for malformed settings', () => {
    const s = pitrClusterSettings({ PITR_CLUSTER_NAMESPACE: 'Bad Name!', PITR_JOB_CPU_LIMIT: '2; rm -rf /' });
    expect(s.namespace).toBe('basefyio-restore');
    expect(s.resources.limits.cpu).toBe('2');
  });
});

describe('restore job manifest', () => {
  const settings = pitrClusterSettings({
    PITR_JOB_IMAGE: 'ghcr.io/talyaglobal/basefyio-cnpg-pg:16-vector-postgis-abc',
    POSTGRES_USER: 'basefyio',
    POSTGRES_PASSWORD: 'secret-pw',
  });
  const input = {
    runId: 'ab12cd34',
    projectId: 'p1',
    backupId: '20261202T020000',
    target: d('2026-12-02T14:31:00.000Z'),
    primarySettings: { max_connections: '300' },
    createdAt: d('2026-12-02T15:00:00.000Z'),
  };

  it('builds one Job on the reused volume, with the read-only archive secret and no token', () => {
    const job: any = buildRestoreJob(settings, input);
    expect(job.kind).toBe('Job');
    expect(job.metadata.name).toBe('pitr-ab12cd34');
    expect(job.metadata.namespace).toBe('basefyio-restore');
    expect(job.metadata.labels).toMatchObject({ app: 'pitr-restore', 'basefyio.io/pitr-run': 'ab12cd34' });
    expect(job.spec.backoffLimit).toBe(0);
    const pod = job.spec.template.spec;
    expect(pod.automountServiceAccountToken).toBe(false);
    expect(pod.volumes).toEqual([{ name: 'scratch', persistentVolumeClaim: { claimName: 'pitr-restore-scratch' } }]);
    const c = pod.containers[0];
    const env = Object.fromEntries(c.env.map((e: any) => [e.name, e.value ?? e.valueFrom]));
    expect(env.TARGET_TIME).toBe('2026-12-02 14:31:00.000+00');
    expect(env.BACKUP_ID).toBe('20261202T020000');
    expect(env.MAX_CONNECTIONS).toBe('300');
    expect(env.AWS_ACCESS_KEY_ID).toEqual({ secretKeyRef: { name: 'pitr-archive-readonly', key: 'PITR_ARCHIVE_ACCESS_KEY' } });
    // The platform password never goes into the Job.
    expect(JSON.stringify(job)).not.toContain('secret-pw');
    // The script never archives into the live store.
    expect(c.command[2]).toContain('archive_mode = off');
    expect(c.command[2]).toContain("recovery_target_action = 'promote'");
  });

  it('refuses ids that could reach the shell or a wrong object', () => {
    expect(() => buildRestoreJob(settings, { ...input, backupId: '2026; rm -rf /' })).toThrow();
    expect(() => restoreJobName('../x')).toThrow();
    expect(() => buildRestoreJob({ ...settings, jobImage: '' }, input)).toThrow(/PITR_JOB_IMAGE/);
  });

  it('keeps only plain values of the mirrored settings', () => {
    expect(
      sanitizePrimarySettings([
        { name: 'max_connections', setting: '300' },
        { name: 'max_locks_per_transaction', setting: "64'; drop" },
        { name: 'shared_preload_libraries', setting: 'pg_stat_statements' },
        { name: 'work_mem', setting: '8192' },
      ]),
    ).toEqual({ max_connections: '300', shared_preload_libraries: 'pg_stat_statements' });
  });

  it('writes recovery_target_time in the form Postgres accepts', () => {
    expect(recoveryTargetLiteral(d('2026-12-02T14:31:05.123Z'))).toBe('2026-12-02 14:31:05.123+00');
  });
});

describe('recovery window from the barman archive', () => {
  const info = (id: string, end: string, status = 'DONE') =>
    parseBackupInfo(id, `backup_id=${id}\nstatus=${status}\nbegin_time=${end}\nend_time=${end}\n`);

  it('parses barman times with microseconds and offsets', () => {
    expect(parseBarmanTime('2026-11-28 02:03:44.123456+00:00')?.toISOString()).toBe('2026-11-28T02:03:44.123Z');
    expect(parseBarmanTime('None')).toBeNull();
  });

  it('finds backup ids in a listing and ignores other keys', () => {
    expect(
      backupIdsFromKeys(
        ['pg/base/20261201T020000/backup.info', 'pg/base/20261201T020000/data.tar.gz', 'pg/wals/x', 'pg/base/junk/backup.info'],
        'pg',
      ),
    ).toEqual(['20261201T020000']);
  });

  it('runs from the end of the oldest finished base to the last archived segment', () => {
    const now = d('2026-12-03T12:00:00Z');
    const w = computeClusterWindow({
      bases: [
        info('20261202T020000', '2026-12-02 02:10:00+00:00'),
        info('20261201T020000', '2026-12-01 02:12:00+00:00'),
        info('20261203T020000', '2026-12-03 02:20:00+00:00', 'FAILED'),
      ],
      archiver: { lastArchivedAt: d('2026-12-03T11:58:00Z'), lastFailedAt: null, failedCount: 0, archivedCount: 42 },
      now,
      retentionDays: 14,
    });
    expect(w).toMatchObject({
      earliest: '2026-12-01T02:12:00.000Z',
      latest: '2026-12-03T11:58:00.000Z',
      continuousFrom: '2026-12-01T02:12:00.000Z',
      baseBackupCount: 2,
      walSegmentCount: 42,
      archivingHealthy: true,
    });
  });

  it('is empty without a finished base, and flags a stalled or failing archiver', () => {
    const now = d('2026-12-03T12:00:00Z');
    expect(computeClusterWindow({ bases: [], archiver: null, now, retentionDays: 14 }).earliest).toBeNull();
    const stalled = computeClusterWindow({
      bases: [info('20261201T020000', '2026-12-01 02:12:00+00:00')],
      archiver: { lastArchivedAt: d('2026-12-03T10:00:00Z'), lastFailedAt: null, failedCount: 0, archivedCount: 1 },
      now,
      retentionDays: 14,
    });
    expect(stalled.archivingHealthy).toBe(false);
    expect(stalled.latest).toBe('2026-12-03T10:00:00.000Z');
    const failing = computeClusterWindow({
      bases: [info('20261201T020000', '2026-12-01 02:12:00+00:00')],
      archiver: {
        lastArchivedAt: d('2026-12-03T11:59:00Z'),
        lastFailedAt: d('2026-12-03T11:59:30Z'),
        failedCount: 3,
        archivedCount: 1,
      },
      now,
      retentionDays: 14,
    });
    expect(failing.archivingHealthy).toBe(false);
  });

  it('chooses the newest finished base that ended before the target', () => {
    const bases = [
      info('20261201T020000', '2026-12-01 02:12:00+00:00'),
      info('20261202T020000', '2026-12-02 02:10:00+00:00'),
      info('20261203T020000', '2026-12-03 02:10:00+00:00', 'FAILED'),
    ];
    expect(chooseBaseBackup(bases, d('2026-12-03T09:00:00Z'))?.backupId).toBe('20261202T020000');
    expect(chooseBaseBackup(bases, d('2026-12-02T02:05:00Z'))?.backupId).toBe('20261201T020000');
    expect(chooseBaseBackup(bases, d('2026-12-01T02:00:00Z'))).toBeNull();
  });

  it('explains a target outside the window', () => {
    const w = { earliest: '2026-12-01T02:12:00.000Z', latest: '2026-12-03T11:58:00.000Z' } as any;
    expect(targetOutsideWindow(w, d('2026-12-02T00:00:00Z'))).toBeNull();
    expect(targetOutsideWindow(w, d('2026-11-30T00:00:00Z'))).toMatchObject({ code: 'PITR_TARGET_TOO_EARLY', message: expect.stringMatching(/before the earliest/), details: { earliest: w.earliest } });
    expect(targetOutsideWindow(w, d('2026-12-03T11:59:00Z'))).toMatchObject({ code: 'PITR_TARGET_TOO_LATE', message: expect.stringMatching(/after the latest/) });
    expect(targetOutsideWindow({ earliest: null, latest: null } as any, d('2026-12-02T00:00:00Z'))).toMatchObject({ code: 'PITR_NO_PLATFORM_BACKUP', message: expect.stringMatching(/no completed base/) });
  });
});

describe('orphan sweep', () => {
  const now = d('2026-12-03T12:00:00Z');
  const job = (runId: string, created: string, name = `pitr-${runId}`) =>
    summarizeJob({ metadata: { name, labels: { 'basefyio.io/pitr-run': runId }, creationTimestamp: created } });

  it('deletes jobs of dead runs after the grace period and anything past the age limit', () => {
    const jobs = [
      job('aaaaaaaa', '2026-12-03T11:55:00Z'), // dead but within grace
      job('bbbbbbbb', '2026-12-03T11:00:00Z'), // dead, past grace
      job('cccccccc', '2026-12-03T11:00:00Z'), // running
      job('dddddddd', '2026-12-03T04:00:00Z'), // running but too old
      job('eeeeeeee', '2026-12-03T11:00:00Z', 'something-else'), // not ours
    ];
    const out = selectOrphanJobs(jobs, new Set(['cccccccc', 'dddddddd']), now, 6 * 3_600_000);
    expect(out.sort()).toEqual(['pitr-bbbbbbbb', 'pitr-dddddddd']);
  });

  it('expires rollback copies by the stamp in their key', () => {
    const keys = [
      { name: 'p1/pre-restore/2026-11-20T10-00-00-000Z.dump', takenAt: d('2026-11-20T10:00:00Z') },
      { name: 'p1/pre-restore/2026-12-01T10-00-00-000Z.dump', takenAt: d('2026-12-01T10:00:00Z') },
      { name: 'p1/base/2026-11-20T10-00-00-000Z.dump', takenAt: d('2026-11-20T10:00:00Z') },
    ];
    expect(selectExpiredRollbackCopies(keys, now, 7)).toEqual(['p1/pre-restore/2026-11-20T10-00-00-000Z.dump']);
  });
});

describe('error mapping', () => {
  it('maps Kubernetes answers to customer-safe messages', () => {
    const quota = mapKubeError(new KubeApiError(403, 'Forbidden', 'pods "x" is forbidden: exceeded quota: project-quota'), 'creating');
    expect(quota.userMessage).toMatch(/no capacity/);
    expect(quota.alert).toBe(true);
    const rbac = mapKubeError(new KubeApiError(403, 'Forbidden', 'cannot create resource "jobs"'), 'creating');
    expect(rbac.userMessage).toMatch(/not fully set up/);
    const busy = mapKubeError(new KubeApiError(409, 'AlreadyExists', 'exists'), 'creating');
    expect(busy.alert).toBe(false);
    const net = mapKubeError(new Error('ECONNREFUSED'), 'creating');
    expect(net.detail).toMatch(/ECONNREFUSED/);
    const passthrough = new PitrRestoreError('a', 'b', false);
    expect(mapKubeError(passthrough, 'x')).toBe(passthrough);
  });

  it('reads job state from its status', () => {
    expect(jobState({ status: {} }).state).toBe('running');
    expect(jobState({ status: { failed: 1 } }).state).toBe('failed');
    expect(jobState({ status: { conditions: [{ type: 'Failed', status: 'True', reason: 'DeadlineExceeded' }] } })).toEqual({
      state: 'failed',
      reason: 'DeadlineExceeded',
    });
    expect(jobState({ status: { succeeded: 1 } }).state).toBe('finished');
  });

  it('explains a target the archive does not reach yet', () => {
    const e = describeRecoveryFailure('BackoffLimitExceeded', 'FATAL:  recovery ended before configured recovery target was reached');
    expect(e.userMessage).toMatch(/does not reach that time/);
    expect(e.alert).toBe(false);
    expect(describeRecoveryFailure('DeadlineExceeded', null).userMessage).toMatch(/too long/);
  });

  it('never reads a platform database out of the recovered copy', () => {
    expect(assertProjectDatabaseName('kb_0123abcd')).toBe('kb_0123abcd');
    expect(assertProjectDatabaseName('my-shop')).toBe('my-shop');
    for (const bad of ['kolaybase', 'keycloak', 'postgres', 'template1', 'x; drop', '']) {
      expect(() => assertProjectDatabaseName(bad)).toThrow(PitrRestoreError);
    }
    expect(() => assertProjectDatabaseName('platform', { POSTGRES_DB: 'platform' })).toThrow(PitrRestoreError);
  });
});

describe('Kubernetes client', () => {
  it('raises KubeApiError with status and reason, and treats a missing Job as deleted', async () => {
    const transport = jest.fn(async (method: string) =>
      method === 'DELETE'
        ? { status: 404, body: { reason: 'NotFound', message: 'jobs "pitr-x" not found' } }
        : { status: 403, body: { reason: 'Forbidden', message: 'nope' } },
    );
    const kube = new KubeClient(transport);
    await expect(kube.getJob('ns', 'pitr-x')).rejects.toMatchObject({ status: 403, reason: 'Forbidden' });
    await expect(kube.deleteJob('ns', 'pitr-x')).resolves.toBeUndefined();
    expect(transport).toHaveBeenCalledWith('DELETE', '/apis/batch/v1/namespaces/ns/jobs/pitr-x', expect.objectContaining({ propagationPolicy: 'Background' }));
  });

  it('answers null for logs it may not read', async () => {
    const kube = new KubeClient(async () => ({ status: 403, body: { reason: 'Forbidden' } }));
    await expect(kube.jobLogTail('ns', 'pitr-x')).resolves.toBeNull();
  });
});
