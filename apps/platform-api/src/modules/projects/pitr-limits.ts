import { pitrDriver } from './pitr-cluster/pitr-cluster.config';

export const intFromEnv = (name: string, fallback: number) => {
  const n = Number.parseInt(process.env[name] ?? '', 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

/** How long a throwaway may spend replaying WAL before the run gives up. */
export const recoveryWaitMs = () => intFromEnv('PITR_RECOVERY_WAIT_MINUTES', 15) * 60_000;
/**
 * Hard deadline for one whole restore job. The Kubernetes driver restores the
 * whole server from the archive before it can replay, so its default is longer.
 */
export const restoreTimeoutMs = () =>
  intFromEnv('PITR_RESTORE_TIMEOUT_MINUTES', pitrDriver() === 'cluster' ? 240 : 60) * 60_000;
/** Above this many dump entries the final load is not run as one transaction. */
export const atomicMaxObjects = () => intFromEnv('PITR_ATOMIC_MAX_OBJECTS', 4000);
