import { computeWorkerMode } from './modules/infrastructure/compute/compute-settings';
import { parseMigrationWorkerMode } from './modules/source-migration/worker/migration-worker-mode';

/**
 * Which kind of process this is. One image, several roles, chosen by environment:
 *
 *  - `api` (default): the platform API.
 *  - `compute-worker`: COMPUTE_WORKER=only. Runs dedicated compute jobs and serves /api/health,
 *    nothing else (compute-worker.main.ts).
 *  - `migration-worker`: MIGRATION_WORKER=only. Runs the import/migration queue and serves /api/health,
 *    nothing else (source-migration/worker/worker-bootstrap.ts).
 *
 * The single place that decides; other worker roles are added here. Throws, so the process does not start,
 * when MIGRATION_WORKER holds anything but unset, `off` or `only`, or when both workers are asked for at once.
 */
export type ProcessBootMode = 'api' | 'compute-worker' | 'migration-worker';

export function processBootMode(env: NodeJS.ProcessEnv = process.env): ProcessBootMode {
  const compute = computeWorkerMode(env) === 'only';
  const migration = parseMigrationWorkerMode(env) === 'only';
  if (compute && migration) {
    throw new Error('COMPUTE_WORKER=only and MIGRATION_WORKER=only ask for two worker roles in one process; set one');
  }
  if (compute) return 'compute-worker';
  if (migration) return 'migration-worker';
  return 'api';
}
