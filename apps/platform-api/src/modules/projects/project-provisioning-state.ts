/**
 * Async project creation (#287, #331): the state a PROVISIONING project carries.
 *
 * `POST /api/projects?async=1` saves the project row as PROVISIONING and returns 202; the
 * replica that took the request finishes the setup in the background and records each step
 * in `projects.provisioning_state`, so a refresh, another tab or another replica can show
 * progress. The project ends ACTIVE, or FAILED with a reason after everything created for it
 * was removed. A project stuck in PROVISIONING longer than `PROVISIONING_STUCK_AFTER_MS` (the
 * replica died) is failed and cleaned up by the sweep on the cron leader.
 *
 * Everything here is pure: the service reads and writes the JSON, these functions decide.
 */

import { codeBeside, setupErrorCode } from '../../common/text-codes/screen-text-codes';
import type { TextCode } from '../../common/text-codes/text-codes';

export const PROVISIONING_STEPS = ['database', 'authentication', 'api'] as const;
export type ProvisioningStepKey = (typeof PROVISIONING_STEPS)[number];
export type ProvisioningStepState = 'pending' | 'running' | 'done' | 'failed';

export const PROVISIONING_STEP_LABELS: Record<ProvisioningStepKey, string> = {
  database: 'Database',
  authentication: 'Authentication',
  api: 'API',
};

/** A project still PROVISIONING after this long is failed by the sweep. */
export const PROVISIONING_STUCK_AFTER_MS = 10 * 60_000;

/** Same name, same user, inside this window: the create answers with the project already being set up. */
export const PROVISIONING_DEDUPE_WINDOW_MS = PROVISIONING_STUCK_AFTER_MS;

export const PROVISIONING_STUCK_MESSAGE =
  'Setup did not finish within 10 minutes. Everything created for it was removed. Retry or delete the project.';

/**
 * Preview branches (#178, #297): the replica running a branch setup fails it after this long,
 * whichever step hangs. A normal setup takes 20 to 60 seconds.
 */
export const BRANCH_SETUP_DEADLINE_MS = 5 * 60_000;

/** The sweep fails a branch still PROVISIONING after this long (its replica went away). */
export const BRANCH_STUCK_AFTER_MS = BRANCH_SETUP_DEADLINE_MS + 2 * 60_000;

/**
 * After a branch setup passed its deadline, the hung attempt may still finish (and then remove
 * what it made) for up to this long. Retry and delete wait for it, so attempts never stack and
 * the failed row, which holds the names, keeps its place in the per-project limit meanwhile.
 */
export const BRANCH_LATE_CLEANUP_HOLD_MS = 10 * 60_000;

export const BRANCH_STUCK_MESSAGE =
  'Branch setup was interrupted (the server restarted while it ran). Everything created for it was removed. Retry or delete the branch.';

export interface ProvisioningStepRecord {
  state: ProvisioningStepState;
  startedAt?: string;
  finishedAt?: string;
}

/** What the create needs again on Retry that the row does not hold. Never a secret. */
export interface ProvisioningInput {
  starter?: string | null;
}

export interface ProvisioningStateDoc {
  version: 1;
  startedAt: string;
  finishedAt?: string;
  /** Host name of the replica running the setup. */
  replica?: string;
  attempt: number;
  steps: Record<ProvisioningStepKey, ProvisioningStepRecord>;
  error?: string;
  input?: ProvisioningInput;
  /** Set when a deadline failed the setup while its work still ran: retry/delete wait until then. */
  lateCleanupUntil?: string;
}

const ALLOWED: Record<ProvisioningStepState, ProvisioningStepState[]> = {
  pending: ['running', 'done', 'failed'],
  running: ['done', 'failed'],
  done: [],
  failed: [],
};

export function initialProvisioningState(
  now: Date,
  opts: { replica?: string; attempt?: number; input?: ProvisioningInput } = {},
): ProvisioningStateDoc {
  const steps = {} as Record<ProvisioningStepKey, ProvisioningStepRecord>;
  for (const key of PROVISIONING_STEPS) steps[key] = { state: 'pending' };
  return {
    version: 1,
    startedAt: now.toISOString(),
    replica: opts.replica,
    attempt: opts.attempt ?? 1,
    steps,
    ...(opts.input ? { input: opts.input } : {}),
  };
}

/** True when a step may move from `from` to `to` (a finished step never changes). */
export function canTransition(from: ProvisioningStepState, to: ProvisioningStepState): boolean {
  return ALLOWED[from].includes(to);
}

/** A copy with one step moved on; an illegal move returns the state unchanged. */
export function withStep(
  doc: ProvisioningStateDoc,
  step: ProvisioningStepKey,
  to: ProvisioningStepState,
  now: Date,
): ProvisioningStateDoc {
  const cur = doc.steps[step] ?? { state: 'pending' };
  if (!canTransition(cur.state, to)) return doc;
  const at = now.toISOString();
  const next: ProvisioningStepRecord = { ...cur, state: to };
  if (to === 'running') next.startedAt = at;
  if (to === 'done' || to === 'failed') {
    next.startedAt = cur.startedAt ?? at;
    next.finishedAt = at;
  }
  return { ...doc, steps: { ...doc.steps, [step]: next } };
}

/** Every step done, the document closed. */
export function completedState(doc: ProvisioningStateDoc, now: Date): ProvisioningStateDoc {
  let out = doc;
  for (const key of PROVISIONING_STEPS) out = withStep(out, key, 'done', now);
  return { ...out, finishedAt: now.toISOString(), error: undefined };
}

/** Closed with a reason: a running step is marked failed, untouched ones stay pending. */
export function failedState(doc: ProvisioningStateDoc, message: string, now: Date): ProvisioningStateDoc {
  let out = doc;
  for (const key of PROVISIONING_STEPS) {
    if (out.steps[key]?.state === 'running') out = withStep(out, key, 'failed', now);
  }
  return { ...out, finishedAt: now.toISOString(), error: message };
}

/** Reads the stored JSON defensively; anything unrecognised yields null. */
export function parseProvisioningState(value: unknown): ProvisioningStateDoc | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Partial<ProvisioningStateDoc>;
  if (v.version !== 1 || typeof v.startedAt !== 'string' || !v.steps || typeof v.steps !== 'object') return null;
  return v as ProvisioningStateDoc;
}

/**
 * Whether the sweep should fail this project. `startedAt` from the state wins; without one
 * the row's last update is used, so a row with a broken document is still swept.
 */
export function isProvisioningStuck(
  row: { status: string; updatedAt: Date; provisioningState?: unknown },
  now: Date,
  afterMs = PROVISIONING_STUCK_AFTER_MS,
): boolean {
  if (row.status !== 'PROVISIONING') return false;
  const doc = parseProvisioningState(row.provisioningState);
  const since = doc ? Date.parse(doc.startedAt) : row.updatedAt.getTime();
  if (!Number.isFinite(since)) return true;
  return now.getTime() - since > afterMs;
}

/**
 * A customer-facing error for a failed setup: the first line of the cause, never a stack,
 * a connection string or a password, and never longer than 300 characters.
 */
export function provisioningErrorMessage(err: unknown): string {
  const raw =
    (err as any)?.response?.message ?? (err as any)?.message ?? (typeof err === 'string' ? err : '') ?? '';
  const text = (Array.isArray(raw) ? raw.join('; ') : String(raw)).split('\n')[0].trim();
  const scrubbed = text
    .replace(/postgres(ql)?:\/\/[^\s]+/gi, '[connection]')
    .replace(/password[=:]\s*\S+/gi, 'password=[hidden]');
  const base = scrubbed || 'unknown error';
  return `Project setup failed: ${base}`.slice(0, 300);
}

export interface PublicProvisioning {
  status: string;
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
  /** The machine-readable form of `error`, for a line the platform wrote. */
  errorCode?: TextCode;
  steps: Array<{ key: ProvisioningStepKey; label: string; state: ProvisioningStepState }>;
}

/** What `GET /api/projects/:id` and `/provisioning` answer about the setup. */
export function publicProvisioning(row: {
  status: string;
  provisioningState?: unknown;
  provisioningError?: string | null;
}): PublicProvisioning {
  const doc = parseProvisioningState(row.provisioningState);
  const error = row.status === 'FAILED' ? (row.provisioningError ?? doc?.error ?? 'Project setup failed') : null;
  const active = row.status !== 'PROVISIONING' && row.status !== 'FAILED';
  return {
    status: row.status,
    startedAt: doc?.startedAt ?? null,
    finishedAt: doc?.finishedAt ?? null,
    error,
    ...codeBeside('errorCode', setupErrorCode, error),
    steps: PROVISIONING_STEPS.map((key) => ({
      key,
      label: PROVISIONING_STEP_LABELS[key],
      state: active ? 'done' : (doc?.steps?.[key]?.state ?? 'pending'),
    })),
  };
}

/** A status that is not ready for use: the project's routes answer 409 while it lasts. */
export function isSetupStatus(status: string | null | undefined): status is 'PROVISIONING' | 'FAILED' {
  return status === 'PROVISIONING' || status === 'FAILED';
}

/**
 * Seconds until a failed branch may be retried or deleted: > 0 while the attempt that passed
 * its deadline may still be running (see BRANCH_LATE_CLEANUP_HOLD_MS), else 0.
 */
export function lateCleanupWaitSeconds(provisioningState: unknown, now: Date): number {
  const until = parseProvisioningState(provisioningState)?.lateCleanupUntil;
  const t = until ? Date.parse(until) : NaN;
  if (!Number.isFinite(t)) return 0;
  return Math.max(0, Math.ceil((t - now.getTime()) / 1000));
}
