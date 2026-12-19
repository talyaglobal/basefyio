import { computeWorkerMode } from './modules/infrastructure/compute/compute-settings';

/**
 * Which kind of process this is. One image, several roles, chosen by environment:
 *
 *  - `api` (default): the platform API.
 *  - `compute-worker`: COMPUTE_WORKER=only. Runs dedicated compute jobs and serves /api/health,
 *    nothing else (compute-worker.main.ts).
 *
 * The single place that decides; other worker roles are added here.
 */
export type ProcessBootMode = 'api' | 'compute-worker';

export function processBootMode(env: NodeJS.ProcessEnv = process.env): ProcessBootMode {
  if (computeWorkerMode(env) === 'only') return 'compute-worker';
  return 'api';
}
