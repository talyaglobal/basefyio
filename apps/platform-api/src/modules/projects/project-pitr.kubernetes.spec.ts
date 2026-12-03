import { ServiceUnavailableException } from '@nestjs/common';
import { ProjectPitrService, PitrRestoreError } from './project-pitr.service';

const PROJECT = {
  id: 'p1',
  teamId: 't1',
  name: 'demo',
  dbName: 'kb_1',
  dbUser: 'u',
  dbPassword: 'pw',
  dbHost: 'postgres',
  dbPort: 5432,
  databaseType: 'RELATIONAL',
};

const KEYS = ['KUBERNETES_SERVICE_HOST', 'PITR_CLUSTER_MODE', 'PITR_PLATFORM'];
const saved: Record<string, string | undefined> = {};
beforeEach(() => {
  for (const k of KEYS) saved[k] = process.env[k];
  process.env.KUBERNETES_SERVICE_HOST = '10.96.0.1';
  delete process.env.PITR_CLUSTER_MODE;
  delete process.env.PITR_PLATFORM;
});
afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

function build(cluster?: any) {
  const prisma = {
    project: { findFirst: jest.fn().mockResolvedValue(PROJECT), findMany: jest.fn().mockResolvedValue([PROJECT]) },
    teamMember: { findUnique: jest.fn().mockResolvedValue({ role: 'OWNER' }) },
    user: { findUnique: jest.fn().mockResolvedValue({ role: 'ROOT' }) },
  };
  const storage = {
    listPlatformObjects: jest.fn().mockResolvedValue([]),
    getPlatformObject: jest.fn(),
    uploadPlatformFileFromPath: jest.fn(),
    removePlatformObject: jest.fn(),
  };
  const svc = new ProjectPitrService(prisma as any, storage as any, { append: jest.fn() } as any, {} as any, { raise: jest.fn() } as any, cluster);
  return { svc, prisma, storage };
}

const ctx = () => ({ signal: new AbortController().signal, phase: jest.fn(async () => undefined) });

describe('ProjectPitrService on Kubernetes', () => {
  it('with the switch off: honest window, restores refused, no snapshot fallback, no compose loops', async () => {
    const { svc, prisma, storage } = build();
    await expect(svc.getRecoveryWindow('p1', 'u1')).resolves.toMatchObject({
      mode: 'unavailable',
      exactRecovery: false,
      earliest: null,
    });
    await expect(svc.validateRestoreTarget(PROJECT as any, '2026-12-01T00:00:00Z')).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    await expect(svc.executeRestore(PROJECT as any, new Date('2026-12-01T00:00:00Z'), 'u1', ctx() as any)).rejects.toBeInstanceOf(
      PitrRestoreError,
    );
    expect(storage.getPlatformObject).not.toHaveBeenCalled();

    // The nightly job only prunes; it takes no pg_basebackup and no per-project dump.
    await svc.runDailyBaseBackups();
    expect(prisma.project.findMany).not.toHaveBeenCalled();
    expect(storage.uploadPlatformFileFromPath).not.toHaveBeenCalled();
    await expect(svc.runClusterBaseBackupNow('root')).rejects.toThrow(/CloudNativePG/);
    await expect(svc.shipWalSegments()).resolves.toBeUndefined();
  });

  it('with the switch on: the Kubernetes driver answers the window and the restore', async () => {
    process.env.PITR_CLUSTER_MODE = 'on';
    const cluster = {
      getWindow: jest.fn().mockResolvedValue({
        earliest: '2026-12-01T02:12:00.000Z',
        latest: '2026-12-03T11:58:00.000Z',
        continuousFrom: '2026-12-01T02:12:00.000Z',
        baseBackupCount: 2,
        walSegmentCount: 9,
        retentionDays: 14,
        archivingHealthy: true,
      }),
      validateTarget: jest.fn().mockResolvedValue(undefined),
      executeRestore: jest.fn().mockResolvedValue({ method: 'wal-replay', exact: true }),
      cleanupRun: jest.fn(),
    };
    const { svc } = build(cluster);
    await expect(svc.getRecoveryWindow('p1', 'u1')).resolves.toMatchObject({ mode: 'cluster', exactRecovery: true, retentionDays: 14 });
    await svc.validateRestoreTarget(PROJECT as any, '2026-12-02T00:00:00Z');
    expect(cluster.validateTarget).toHaveBeenCalled();
    await svc.executeRestore(PROJECT as any, new Date('2026-12-02T00:00:00Z'), 'u1', ctx() as any);
    expect(cluster.executeRestore).toHaveBeenCalled();
    await svc.cleanupRun('abcdef12');
    expect(cluster.cleanupRun).toHaveBeenCalledWith('abcdef12');
  });
});
