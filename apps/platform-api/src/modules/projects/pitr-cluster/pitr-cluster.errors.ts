import { PitrRestoreError } from '../pitr-restore-error';
import { KubeApiError } from './kube-client';

const UNCHANGED = 'Your database was not changed.';

/** Turn a Kubernetes API failure into a restore error for the dashboard and the operator. */
export function mapKubeError(err: unknown, step: string): PitrRestoreError {
  if (err instanceof PitrRestoreError) return err;
  if (err instanceof KubeApiError) {
    const detail = `kubernetes ${err.status}${err.reason ? ` ${err.reason}` : ''} while ${step}: ${err.message}`;
    if (err.status === 403 && /exceeded quota|forbidden: exceeded/i.test(err.message)) {
      return new PitrRestoreError(
        `There is no capacity to run a point-in-time restore right now. ${UNCHANGED} Our team has been notified; please try again later.`,
        detail,
        true,
      );
    }
    if (err.status === 401 || err.status === 403) {
      return new PitrRestoreError(
        `Point-in-time recovery is not fully set up on the platform yet. ${UNCHANGED} Our team has been notified.`,
        detail,
        true,
      );
    }
    if (err.status === 409) {
      return new PitrRestoreError(
        `Another restore is still using the recovery workspace. ${UNCHANGED} Please try again in a few minutes.`,
        detail,
        false,
      );
    }
    return new PitrRestoreError(
      `The recovery workspace could not be started. ${UNCHANGED} Our team has been notified.`,
      detail,
      true,
    );
  }
  const message = String((err as any)?.message ?? err);
  return new PitrRestoreError(
    `The platform could not reach its recovery workspace. ${UNCHANGED} Our team has been notified.`,
    `kubernetes request failed while ${step}: ${message}`,
    true,
  );
}

export type JobState =
  | { state: 'running' }
  | { state: 'failed'; reason: string }
  | { state: 'finished' };

/** Where a restore Job is, from its status alone. */
export function jobState(job: any): JobState {
  const status = job?.status ?? {};
  const conditions: any[] = Array.isArray(status.conditions) ? status.conditions : [];
  const failed = conditions.find((c) => c?.type === 'Failed' && c?.status === 'True');
  if (failed || (Number(status.failed) || 0) >= 1) {
    return { state: 'failed', reason: String(failed?.reason || failed?.message || 'the restore pod failed') };
  }
  // The script only exits 0 after it was told to stop; finished before we
  // read it means the server is gone.
  if (conditions.some((c) => c?.type === 'Complete' && c?.status === 'True') || (Number(status.succeeded) || 0) >= 1) {
    return { state: 'finished' };
  }
  return { state: 'running' };
}

/** A user-facing reason for a recovery that stopped, from the pod's last log lines when they are readable. */
export function describeRecoveryFailure(reason: string, logTail: string | null): PitrRestoreError {
  const log = (logTail || '').replace(/[^\x20-\x7e\n]/g, '').trim();
  const detail = `restore job failed (${reason})${log ? `: ${log.slice(-1500)}` : ''}`;
  if (/recovery ended before configured recovery target was reached/i.test(log)) {
    return new PitrRestoreError(
      `The archived change log does not reach that time yet. ${UNCHANGED} Pick an earlier time or try again in a few minutes.`,
      detail,
      false,
    );
  }
  if (/DeadlineExceeded/i.test(reason)) {
    return new PitrRestoreError(
      `Rebuilding the database at that time took too long and was stopped. ${UNCHANGED} Our team has been notified.`,
      detail,
      true,
    );
  }
  return new PitrRestoreError(
    `The recovery workspace could not rebuild the database at that time. ${UNCHANGED} Our team has been notified.`,
    detail,
    true,
  );
}

/** Platform databases a project restore must never read out of the recovered copy. */
const RESERVED_DATABASES = new Set(['postgres', 'template0', 'template1', 'kolaybase', 'keycloak']);

/** The project's database name, only when it is a plain identifier and not a platform database. */
export function assertProjectDatabaseName(dbName: string, env: NodeJS.ProcessEnv = process.env): string {
  const reserved = new Set(RESERVED_DATABASES);
  if (env.POSTGRES_DB) reserved.add(env.POSTGRES_DB.toLowerCase());
  if (!/^[A-Za-z0-9_][A-Za-z0-9_-]{0,62}$/.test(dbName) || reserved.has(dbName.toLowerCase())) {
    throw new PitrRestoreError(
      `This project's database cannot be recovered automatically. ${UNCHANGED} Please contact support.`,
      `refused database name ${JSON.stringify(dbName)}`,
      true,
    );
  }
  return dbName;
}
