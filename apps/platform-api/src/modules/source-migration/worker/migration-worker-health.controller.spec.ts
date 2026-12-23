import { drainState } from '../../../common/utils/drain-state';
import { MigrationWorkerHealthController } from './migration-worker-health.controller';
import { workerDrainMs } from './worker-bootstrap';

function controller(worker: (() => { isRunning(): boolean }) | null) {
  const processor = {
    get worker() {
      if (!worker) throw new Error('"Worker" has not yet been initialized');
      return worker();
    },
  };
  return new MigrationWorkerHealthController(processor as any);
}

const res = () => ({ status: jest.fn() });

describe('migration worker /api/health', () => {
  afterEach(() => drainState.reset());

  it('200 while the import consumer runs', () => {
    const r = res();
    expect(controller(() => ({ isRunning: () => true })).health(r as any)).toEqual(
      expect.objectContaining({ status: 'ok', role: 'migration-worker', consuming: true }),
    );
    expect(r.status).not.toHaveBeenCalled();
  });

  it('503 before the consumer exists or after it stopped', () => {
    for (const c of [controller(null), controller(() => ({ isRunning: () => false }))]) {
      const r = res();
      expect(c.health(r as any)).toEqual(expect.objectContaining({ status: 'unavailable', consuming: false }));
      expect(r.status).toHaveBeenCalledWith(503);
    }
  });

  it('503 while draining', () => {
    drainState.start();
    const r = res();
    expect(controller(() => ({ isRunning: () => true })).health(r as any)).toEqual(
      expect.objectContaining({ status: 'unavailable', draining: true }),
    );
    expect(r.status).toHaveBeenCalledWith(503);
  });

  it('exits within the Deployment grace period unless told otherwise', () => {
    expect(workerDrainMs({})).toBe(45_000);
    expect(workerDrainMs({ MIGRATION_WORKER_DRAIN_MS: '20000' })).toBe(20_000);
    expect(workerDrainMs({ MIGRATION_WORKER_DRAIN_MS: 'x' })).toBe(45_000);
  });
});
