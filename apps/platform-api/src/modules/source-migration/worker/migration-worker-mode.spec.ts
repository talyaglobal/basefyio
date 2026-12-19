import {
  consumesMigrationQueues,
  isMigrationWorkerProcess,
  migrationConsumers,
  migrationWorkerMode,
  migrationWorkerSeparated,
  parseMigrationWorkerMode,
} from './migration-worker-mode';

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
