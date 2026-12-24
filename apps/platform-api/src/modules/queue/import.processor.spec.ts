// The import service pulls in an ESM-only Keycloak client; only its identity
// matters for constructing the processor here.
jest.mock('../projects/projects.service', () => ({ ProjectsService: class {} }));
jest.mock('../auth/keycloak-admin.service', () => ({ KeycloakAdminService: class {} }));

import { ImportProcessor } from './import.processor';
import type { ImportProgress } from '../projects/supabase-import.service';

type UpdateArgs = { where: { id: string }; data: { supabaseImportLog: any } };

function processorWith(storedLog: unknown) {
  const prisma = {
    project: {
      findUnique: jest.fn(async (_args: unknown) => ({ supabaseImportLog: storedLog })),
      update: jest.fn(async (_args: UpdateArgs) => undefined),
    },
  };
  const processor: any = Object.create(ImportProcessor.prototype);
  processor.prisma = prisma;
  processor.logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
  return { processor, prisma };
}

const syncProgress: ImportProgress = {
  database: { tables: 1, rows: 5, failedTables: [] },
  auth: { users: 0, skipped: 0 },
  storage: { buckets: 0, objects: 0 },
  warnings: [],
  tables: [
    {
      table: 'items',
      sourceRows: 15,
      importedRows: 5,
      destinationRows: 15,
      rowCountMismatch: false,
      sourceCountMethod: 'direct',
      primaryKey: 'present',
    },
  ],
};

describe('ImportProcessor.persistSyncLog', () => {
  it('stores the sync under lastSync and leaves the full-import snapshot as it was', async () => {
    const snapshot = {
      database: { tables: 12, rows: 90000, failedTables: [] },
      auth: { users: 3, skipped: 0 },
      storage: { buckets: 1, objects: 40 },
      warnings: ['old warning'],
      completedAt: '2026-10-01T00:00:00.000Z',
    };
    const { processor, prisma } = processorWith(snapshot);

    await processor.persistSyncLog('p1', syncProgress);

    expect(prisma.project.update).toHaveBeenCalledTimes(1);
    const written = prisma.project.update.mock.calls[0][0].data.supabaseImportLog;
    expect(written).toMatchObject(snapshot);
    expect(written.lastSync).toMatchObject({
      database: { rows: 5 },
      tables: [expect.objectContaining({ table: 'items', sourceRows: 15 })],
    });
    expect(typeof written.lastSync.completedAt).toBe('string');
  });

  it('writes lastSync alone when no import log exists yet', async () => {
    const { processor, prisma } = processorWith(null);
    await processor.persistSyncLog('p1', syncProgress);
    const written = prisma.project.update.mock.calls[0][0].data.supabaseImportLog;
    expect(Object.keys(written)).toEqual(['lastSync']);
  });

  it('never fails the job over a log that could not be written', async () => {
    const { processor, prisma } = processorWith({});
    prisma.project.update.mockRejectedValue(new Error('db down'));
    await expect(processor.persistSyncLog('p1', syncProgress)).resolves.toBeUndefined();
    expect(processor.logger.warn).toHaveBeenCalled();
  });
});

describe('ImportProcessor.runImport — the table pick', () => {
  function running(tables?: string[], mode?: 'sync') {
    const processor: any = Object.create(ImportProcessor.prototype);
    processor.logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
    processor.activity = { append: jest.fn(async () => undefined) };
    processor.prisma = { project: { update: jest.fn(async () => undefined), findUnique: jest.fn(async () => null) } };
    processor.importService = {
      isJobCancelled: jest.fn(() => false),
      watchJobCancel: jest.fn(() => () => undefined),
      runDatabaseImport: jest.fn(async () => undefined),
      runSyncImport: jest.fn(async () => undefined),
      runAuthImport: jest.fn(async () => undefined),
      runStorageImport: jest.fn(async () => undefined),
      runStorageSync: jest.fn(async () => undefined),
      verifyImport: jest.fn(async () => undefined),
    };
    const job: any = {
      id: '9',
      data: { projectId: 'p1', projectName: 'n', baseUrl: 'https://x.supabase.co', serviceRoleKey: 'k', mode, ...(tables ? { tables } : {}) },
      updateProgress: jest.fn(async () => undefined),
    };
    return { processor, job };
  }

  it('hands the pick to the database step', async () => {
    const { processor, job } = running(['public.users']);
    await processor.runImport(job);
    expect(processor.importService.runDatabaseImport.mock.calls[0][5]).toEqual({ tables: ['public.users'] });
  });

  it('hands no pick (every table) for a job that has none', async () => {
    const { processor, job } = running();
    await processor.runImport(job);
    expect(processor.importService.runDatabaseImport.mock.calls[0][5]).toEqual({ tables: undefined });
  });

  it('hands the pick to a sync too', async () => {
    const { processor, job } = running(['public.users'], 'sync');
    await processor.runImport(job);
    expect(processor.importService.runSyncImport.mock.calls[0][6]).toEqual({ repairKeys: false, tables: ['public.users'] });
  });
});

describe('ImportProcessor: the time limit', () => {
  it('stops the run itself, so nothing more is written after the failure was reported', async () => {
    jest.useFakeTimers();
    try {
      const processor: any = Object.create(ImportProcessor.prototype);
      processor.logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
      processor.activity = { append: jest.fn(async () => undefined) };
      processor.prisma = { project: { update: jest.fn(async () => undefined) } };
      let nextTable!: () => void;
      let written = 0;
      processor.importService = {
        isJobCancelled: jest.fn(() => false),
        watchJobCancel: jest.fn(() => () => undefined),
        runDatabaseImport: jest.fn(async (_b, _h, _p, _pr, onProgress: (d: string, n: number) => Promise<void>) => {
          await new Promise<void>((resolve) => (nextTable = resolve));
          await onProgress('second table', 20);
          written++;
        }),
        runAuthImport: jest.fn(),
        runStorageImport: jest.fn(),
        verifyImport: jest.fn(),
      };
      const job: any = {
        id: 'j1',
        name: 'import',
        data: { projectId: 'p1', projectName: 'P', baseUrl: 'https://source.example.com', serviceRoleKey: 'k', dbPassword: 'd' },
        updateProgress: jest.fn(async () => undefined),
        updateData: jest.fn(async () => undefined),
      };
      const result = expect(processor.process(job)).rejects.toThrow('timed out after 8 hours');
      await jest.advanceTimersByTimeAsync(8 * 60 * 60 * 1000);
      await result;

      nextTable();
      await jest.advanceTimersByTimeAsync(1000);
      expect(written).toBe(0);
      expect(processor.importService.runAuthImport).not.toHaveBeenCalled();
      expect(processor.importService.runStorageImport).not.toHaveBeenCalled();
      // One entry in the project log, the failure; no "completed" after it.
      expect(processor.activity.append).toHaveBeenCalledTimes(1);
      expect(processor.prisma.project.update).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });
});
