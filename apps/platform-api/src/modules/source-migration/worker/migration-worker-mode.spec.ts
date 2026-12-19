import {
  consumesMigrationQueues,
  isMigrationWorkerProcess,
  migrationConsumers,
  migrationWorkerMode,
  migrationWorkerSeparated,
  parseMigrationWorkerMode,
} from './migration-worker-mode';
import { processBootMode } from '../../../boot-mode';

describe('MIGRATION_WORKER', () => {
  it('unset (or blank) is the default: consume here, no worker process, nothing separated', () => {
    for (const env of [{}, { MIGRATION_WORKER: '' }, { MIGRATION_WORKER: '  ' }]) {
      expect(parseMigrationWorkerMode(env)).toBe('default');
      expect(consumesMigrationQueues(env)).toBe(true);
      expect(isMigrationWorkerProcess(env)).toBe(false);
      expect(migrationWorkerSeparated(env)).toBe(false);
      expect(migrationConsumers(['ImportProcessor'], env)).toEqual(['ImportProcessor']);
    }
  });

  it('off: an api process that does not consume the migration queues', () => {
    const env = { MIGRATION_WORKER: 'off' };
    expect(parseMigrationWorkerMode(env)).toBe('off');
    expect(consumesMigrationQueues(env)).toBe(false);
    expect(isMigrationWorkerProcess(env)).toBe(false);
    expect(migrationWorkerSeparated(env)).toBe(true);
    expect(migrationConsumers(['ImportProcessor'], env)).toEqual([]);
  });

  it('only: the worker process, which consumes', () => {
    const env = { MIGRATION_WORKER: ' Only ' };
    expect(parseMigrationWorkerMode(env)).toBe('only');
    expect(consumesMigrationQueues(env)).toBe(true);
    expect(isMigrationWorkerProcess(env)).toBe(true);
    expect(migrationWorkerSeparated(env)).toBe(true);
  });

  it('refuses any other value at boot, and reads it as the default everywhere else', () => {
    for (const v of ['on', 'true', 'worker', 'onyl']) {
      expect(() => parseMigrationWorkerMode({ MIGRATION_WORKER: v })).toThrow(/MIGRATION_WORKER/);
      expect(migrationWorkerMode({ MIGRATION_WORKER: v })).toBe('default');
    }
  });
});

describe('processBootMode (boot-mode.ts, the one place that decides)', () => {
  it('picks the role from the two worker switches', () => {
    expect(processBootMode({})).toBe('api');
    expect(processBootMode({ MIGRATION_WORKER: 'off' })).toBe('api');
    expect(processBootMode({ MIGRATION_WORKER: 'only' })).toBe('migration-worker');
    expect(processBootMode({ COMPUTE_WORKER: 'only' })).toBe('compute-worker');
    expect(processBootMode({ COMPUTE_WORKER: 'only', MIGRATION_WORKER: 'off' })).toBe('compute-worker');
    expect(processBootMode({ COMPUTE_WORKER: 'inline', DEDICATED_DB_DRIVER: 'kubernetes', MIGRATION_WORKER: 'only' })).toBe('migration-worker');
  });

  it('refuses two worker roles in one process', () => {
    expect(() => processBootMode({ COMPUTE_WORKER: 'only', MIGRATION_WORKER: 'only' })).toThrow(/two worker roles/);
  });

  it('refuses an invalid MIGRATION_WORKER whatever the other switch says', () => {
    expect(() => processBootMode({ MIGRATION_WORKER: 'yes' })).toThrow(/MIGRATION_WORKER/);
    expect(() => processBootMode({ MIGRATION_WORKER: 'yes', COMPUTE_WORKER: 'only' })).toThrow(/MIGRATION_WORKER/);
  });

  it('leaves COMPUTE_WORKER as it was: an unknown value is the api', () => {
    expect(processBootMode({ COMPUTE_WORKER: 'maybe' })).toBe('api');
  });
});
