import { Readable } from 'stream';
import { PitrClusterService, PITR_WORK_BUCKET } from './pitr-cluster.service';
import { PitrRestoreError } from '../pitr-restore-error';

const PROJECT = {
  id: 'p1',
  teamId: 't1',
  name: 'demo',
  dbName: 'kb_0011aabb',
  dbUser: 'kb_user_1',
  dbPassword: 'project-pw',
  dbHost: 'postgres',
  dbPort: 5432,
  databaseType: 'RELATIONAL',
};

const ENV_KEYS = ['KUBERNETES_SERVICE_HOST', 'PITR_CLUSTER_MODE', 'PITR_JOB_IMAGE', 'POSTGRES_HOST', 'POSTGRES_USER', 'POSTGRES_PASSWORD'];
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  Object.assign(process.env, {
    KUBERNETES_SERVICE_HOST: '10.96.0.1',
    PITR_CLUSTER_MODE: 'on',
    PITR_JOB_IMAGE: 'ghcr.io/talyaglobal/basefyio-cnpg-pg:16-vector-postgis-abc',
    POSTGRES_HOST: 'postgres',
    POSTGRES_USER: 'basefyio',
    POSTGRES_PASSWORD: 'admin-pw',
  });
});
afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

const backupInfo = (end: string) => `status=DONE\nbegin_time=${end}\nend_time=${end}\n`;

function build(opts: { jobs?: any[]; jobStatus?: any[]; dbBytes?: number } = {}) {
  const calls: string[] = [];
  const prisma = {
    $queryRaw: jest.fn((strings: TemplateStringsArray) => {
      const sql = strings.join('?');
      if (sql.includes('pg_stat_archiver')) {
        return Promise.resolve([
          { last_archived_time: new Date(), last_failed_time: null, failed_count: 0n, archived_count: 5n },
        ]);
      }
      if (sql.includes('pg_database_size')) return Promise.resolve([{ bytes: BigInt(opts.dbBytes ?? 50 * 1024 ** 3) }]);
      if (sql.includes('pg_settings')) return Promise.resolve([{ name: 'max_connections', setting: '300' }]);
      return Promise.resolve([]);
    }),
    pitrRestoreJob: { findMany: jest.fn().mockResolvedValue([{ runId: 'cccccccc' }]) },
  };
  const storage = {
    listPlatformObjects: jest.fn(async (bucket: string, prefix: string) => {
      if (bucket === 'basefyio-pg-backups' && prefix === 'pg/base/') {
        return [
          { name: 'pg/base/20261202T020000/backup.info', lastModified: new Date() },
          { name: 'pg/base/20261202T020000/data.tar.gz', lastModified: new Date() },
        ];
      }
      return [];
    }),
    getPlatformObject: jest.fn(async (_b: string, key: string) => ({
      stream: Readable.from([Buffer.from(key.endsWith('backup.info') ? backupInfo('2026-12-02 02:10:00+00:00') : 'dump')]),
    })),
    putPlatformObjectStream: jest.fn(),
    removePlatformObject: jest.fn(async (_b: string, key: string) => {
      calls.push(`remove ${key}`);
    }),
  };
  const activity = { append: jest.fn().mockResolvedValue(undefined) };
  const svc = new PitrClusterService(prisma as any, storage as any, activity as any);

  let statusIdx = 0;
  const statuses = opts.jobStatus ?? [{}];
  const kube = {
    listJobs: jest.fn().mockResolvedValue(opts.jobs ?? []),
    createJob: jest.fn(async (_ns: string, job: any) => {
      calls.push(`create ${job.metadata.name}`);
      return job;
    }),
    getJob: jest.fn(async () => ({ status: statuses[Math.min(statusIdx++, statuses.length - 1)] })),
    deleteJob: jest.fn(async (_ns: string, name: string) => {
      calls.push(`delete ${name}`);
    }),
    jobLogTail: jest.fn().mockResolvedValue('FATAL:  recovery ended before configured recovery target was reached'),
  };
  const tools = {
    query: jest.fn(async (_login: any, _db: string, sql: string) => {
      if (sql.includes('pg_is_in_recovery')) return [{ r: false }];
      if (sql.includes('pg_database')) return [{ ok: 1 }];
      return [];
    }),
    dumpToStorage: jest.fn(async (login: any, db: string, _s: any, _b: string, key: string) => {
      calls.push(`dump ${login.host} ${db} -> ${key}`);
    }),
    countObjects: jest.fn().mockResolvedValue(12),
    restoreFromStorage: jest.fn(async (login: any, db: string, _s: any, _b: string, key: string, o: any) => {
      calls.push(`restore ${login.user}@${login.host} ${db} <- ${key} atomic=${o.atomic}`);
    }),
  };
  svc.kubeFactory = () => kube as any;
  svc.tools = tools as any;
  svc.sleep = async () => undefined;
  return { svc, prisma, storage, activity, kube, tools, calls };
}

function ctx() {
  const controller = new AbortController();
  const phases: string[] = [];
  const runs: string[] = [];
  return {
    controller,
    phases,
    runs,
    value: {
      signal: controller.signal,
      phase: async (p: string) => {
        phases.push(p);
      },
      onRun: async (id: string) => {
        runs.push(id);
      },
    },
  };
}

const TARGET = new Date('2026-12-02T14:31:00Z');

describe('PitrClusterService.executeRestore', () => {
  it('restores through one Job, saves a rollback copy before writing, and always deletes the Job', async () => {
    const { svc, calls, activity, kube } = build();
    const c = ctx();
    const result = await svc.executeRestore(PROJECT as any, TARGET, 'u1', c.value as any);

    expect(result).toMatchObject({ method: 'wal-replay', exact: true, restoredTo: TARGET.toISOString() });
    expect(result.message).toMatch(/To undo it, recover to/);
    expect(c.phases).toEqual(['preparing', 'replaying', 'extracting', 'extracting', 'restoring']);
    const runId = c.runs[0];
    expect(runId).toMatch(/^[0-9a-f]{8}$/);

    const job = kube.createJob.mock.calls[0][1];
    expect(job.metadata.name).toBe(`pitr-${runId}`);
    expect(job.metadata.annotations['basefyio.io/pitr-backup-id']).toBe('20261202T020000');

    expect(calls).toEqual([
      `create pitr-${runId}`,
      `dump pitr-restore.basefyio-restore.svc kb_0011aabb -> p1/recovered/${runId}.dump`,
      `delete pitr-${runId}`,
      expect.stringMatching(/^dump postgres kb_0011aabb -> p1\/pre-restore\/.+\.dump$/),
      `restore kb_user_1@postgres kb_0011aabb <- p1/recovered/${runId}.dump atomic=true`,
      `remove p1/recovered/${runId}.dump`,
    ]);
    expect(activity.append).toHaveBeenCalledWith(
      'p1',
      expect.objectContaining({ metadata: expect.objectContaining({ driver: 'kubernetes-job', atomic: true }) }),
    );
  });

  it('reports a failed recovery from the Job and never writes into the database', async () => {
    const { svc, tools, calls } = build({ jobStatus: [{ failed: 1 }] });
    const err = await svc.executeRestore(PROJECT as any, TARGET, 'u1', ctx().value as any).catch((e) => e);
    expect(err).toBeInstanceOf(PitrRestoreError);
    expect(err.userMessage).toMatch(/does not reach that time/);
    expect(tools.restoreFromStorage).not.toHaveBeenCalled();
    expect(calls.some((x) => x.startsWith('delete pitr-'))).toBe(true);
  });

  it('refuses while another restore Job holds the workspace', async () => {
    const { svc, kube } = build({ jobs: [{ metadata: { name: 'pitr-aaaaaaaa' } }] });
    const err = await svc.executeRestore(PROJECT as any, TARGET, 'u1', ctx().value as any).catch((e) => e);
    expect(err.userMessage).toMatch(/Another restore/);
    expect(kube.createJob).not.toHaveBeenCalled();
  });

  it('writes nothing when the rollback copy cannot be saved', async () => {
    const { svc, tools } = build();
    tools.dumpToStorage.mockImplementation(async (login: any) => {
      if (login.host === 'postgres') throw new Error('connection refused');
    });
    const err = await svc.executeRestore(PROJECT as any, TARGET, 'u1', ctx().value as any).catch((e) => e);
    expect(err.userMessage).toMatch(/copy of your current database could not be saved/);
    expect(tools.restoreFromStorage).not.toHaveBeenCalled();
  });

  it('refuses a target before the first base, and a server too big for the scratch volume', async () => {
    const early = build();
    const e1 = await early.svc
      .executeRestore(PROJECT as any, new Date('2026-12-01T00:00:00Z'), 'u1', ctx().value as any)
      .catch((e) => e);
    expect(e1.alert).toBe(false);
    expect(early.kube.createJob).not.toHaveBeenCalled();

    const big = build({ dbBytes: 500 * 1024 ** 3 });
    const e2 = await big.svc.executeRestore(PROJECT as any, TARGET, 'u1', ctx().value as any).catch((e) => e);
    expect(e2.detail).toMatch(/scratch volume/);
    expect(big.kube.createJob).not.toHaveBeenCalled();
  });

  it('refuses platform databases before touching the cluster', async () => {
    const { svc, kube } = build();
    const err = await svc
      .executeRestore({ ...PROJECT, dbName: 'kolaybase' } as any, TARGET, 'u1', ctx().value as any)
      .catch((e) => e);
    expect(err).toBeInstanceOf(PitrRestoreError);
    expect(kube.listJobs).not.toHaveBeenCalled();
  });

  it('runs object by object above the atomic limit and says the database may be partial on failure', async () => {
    const { svc, tools } = build();
    tools.countObjects.mockResolvedValue(10_000);
    tools.restoreFromStorage.mockRejectedValue(new Error('boom'));
    const err = await svc.executeRestore(PROJECT as any, TARGET, 'u1', ctx().value as any).catch((e) => e);
    expect(tools.restoreFromStorage.mock.calls[0][5].atomic).toBe(false);
    expect(err.userMessage).toMatch(/partially restored/);
  });
});

describe('PitrClusterService window and sweep', () => {
  it('computes the window from the archive and validates targets', async () => {
    const { svc } = build();
    const w = await svc.getWindow();
    expect(w.earliest).toBe('2026-12-02T02:10:00.000Z');
    expect(w.archivingHealthy).toBe(true);
    await expect(svc.validateTarget(new Date('2026-12-01T00:00:00Z'))).rejects.toThrow(/before the earliest/);
  });

  it('sweeps orphaned Jobs and expired rollback copies only', async () => {
    const { svc, kube, storage } = build({
      jobs: [
        { metadata: { name: 'pitr-bbbbbbbb', labels: { 'basefyio.io/pitr-run': 'bbbbbbbb' }, creationTimestamp: '2020-01-01T00:00:00Z' } },
        { metadata: { name: 'pitr-cccccccc', labels: { 'basefyio.io/pitr-run': 'cccccccc' }, creationTimestamp: new Date().toISOString() } },
      ],
    });
    storage.listPlatformObjects.mockImplementation(async (bucket: string) =>
      bucket === PITR_WORK_BUCKET
        ? [
            { name: 'p1/pre-restore/2020-01-01T00-00-00-000Z.dump', lastModified: new Date('2020-01-01T00:00:00Z') },
            { name: `p1/pre-restore/${new Date().toISOString().replace(/[:.]/g, '-')}.dump`, lastModified: new Date() },
          ]
        : [],
    );
    const out = await svc.sweep();
    expect(out.jobs).toEqual(['pitr-bbbbbbbb']);
    expect(kube.deleteJob).toHaveBeenCalledTimes(1);
    expect(out.copies).toEqual(['p1/pre-restore/2020-01-01T00-00-00-000Z.dump']);
  });

  it('does nothing with the switch off', async () => {
    process.env.PITR_CLUSTER_MODE = 'off';
    const { svc, kube } = build();
    await expect(svc.sweep()).resolves.toEqual({ jobs: [], copies: [] });
    expect(kube.listJobs).not.toHaveBeenCalled();
  });
});
