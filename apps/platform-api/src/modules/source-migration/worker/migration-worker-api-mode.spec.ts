/**
 * The api process (ProjectsModule) in each mode. Module metadata is read when the file loads, so each mode loads
 * the module afresh with the switch set.
 */
const ORIGINAL = process.env.MIGRATION_WORKER;
afterAll(() => {
  if (ORIGINAL === undefined) delete process.env.MIGRATION_WORKER;
  else process.env.MIGRATION_WORKER = ORIGINAL;
});

function loadProjectsModule(value: string | undefined) {
  if (value === undefined) delete process.env.MIGRATION_WORKER;
  else process.env.MIGRATION_WORKER = value;
  let out: { providers: any[]; controllers: any[]; ImportProcessor: any } = null as any;
  jest.isolateModules(() => {
    const { ProjectsModule } = require('../../projects/projects.module');
    const { ImportProcessor } = require('../../queue/import.processor');
    out = {
      providers: Reflect.getMetadata('providers', ProjectsModule),
      controllers: Reflect.getMetadata('controllers', ProjectsModule),
      ImportProcessor,
    };
  });
  return out;
}

const names = (list: any[]) => list.map((p) => (typeof p === 'function' ? p.name : p?.provide?.name ?? String(p?.provide)));

describe('MIGRATION_WORKER unset: the import queue is consumed exactly as before', () => {
  it('ImportProcessor is a provider of ProjectsModule, in its old place (just before FirestoreMigrationService)', () => {
    const { providers } = loadProjectsModule(undefined);
    const list = names(providers);
    const at = list.indexOf('ImportProcessor');
    expect(at).toBeGreaterThan(-1);
    expect(list[at - 1]).toBe('ProjectArchiveImportService');
    expect(list[at + 1]).toBe('FirestoreMigrationService');
    expect(list.filter((n) => n === 'ImportProcessor')).toHaveLength(1);
  }, 60_000);

  it('the consumer keeps its queue and worker options', () => {
    const { ImportProcessor } = loadProjectsModule(undefined);
    expect(Reflect.getMetadata('bullmq:processor_metadata', ImportProcessor)).toEqual(expect.objectContaining({ name: 'import' }));
    expect(Reflect.getMetadata('bullmq:worker_metadata', ImportProcessor)).toEqual({
      concurrency: 2,
      lockDuration: 60_000,
      stalledInterval: 15_000,
      maxStalledCount: 2,
    });
  }, 60_000);

  it('main.ts boots the api (no worker branch taken)', () => {
    const { processBootMode } = require('../../../boot-mode');
    delete process.env.MIGRATION_WORKER;
    expect(processBootMode({ ...process.env, COMPUTE_WORKER: '' })).toBe('api');
  });
});

describe('MIGRATION_WORKER=off: api pods do not consume, routes stay', () => {
  it('ImportProcessor is left out; enqueue, status and cancel stay (their services and controllers are there)', () => {
    const { providers, controllers } = loadProjectsModule('off');
    const list = names(providers);
    expect(list).not.toContain('ImportProcessor');
    expect(list).toContain('SupabaseImportService');
    expect(list).toContain('FirestoreMigrationService');
    // PostgreSQL migrations: start and validate stay on the api pod, but no provider here consumes the import queue,
    // so a postgres-import job waits for the migration worker.
    expect(list).toContain('PostgresMigrationService');
    const importConsumers = providers.filter(
      (p: any) => typeof p === 'function' && Reflect.getMetadata('bullmq:processor_metadata', p)?.name === 'import',
    );
    expect(importConsumers).toEqual([]);
    // Other consumers on api pods are untouched.
    expect(list).toContain('ExportProcessor');
    expect(list).toContain('EmailProcessor');
    expect(names(controllers)).toEqual(expect.arrayContaining(['ProjectsController', 'FirestoreMigrationController', 'PostgresMigrationController']));
  }, 60_000);
  it('the api queues source probes and never consumes them', () => {
    for (const mode of [undefined, 'off']) {
      const { providers } = loadProjectsModule(mode);
      expect(names(providers)).toContain('SourceProbeClient');
      const probeConsumers = providers.filter(
        (p: any) => typeof p === 'function' && Reflect.getMetadata('bullmq:processor_metadata', p)?.name === 'migration-probe',
      );
      expect(probeConsumers).toEqual([]);
    }
  }, 60_000);
});
