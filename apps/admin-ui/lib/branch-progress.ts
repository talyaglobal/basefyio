import type { PreviewBranchListItem } from './types';

/**
 * Where a preview branch stands, for its row in the Branches list (#178, #297). Setup (database
 * and auth realm) runs in the background after Create answers; then the copy from the parent.
 */
export type BranchRowState = 'setting-up' | 'setup-failed' | 'copying' | 'copy-failed' | 'partial' | 'ready';

export function branchRowState(item: Pick<PreviewBranchListItem, 'status' | 'syncStatus'>): BranchRowState {
  if (item.status === 'PROVISIONING') return 'setting-up';
  if (item.status === 'FAILED') return 'setup-failed';
  if (item.syncStatus === 'pending') return 'copying';
  if (item.syncStatus === 'failed') return 'copy-failed';
  if (item.syncStatus === 'partial') return 'partial';
  return 'ready';
}

/** The server fails a branch setup that runs this long (BRANCH_SETUP_DEADLINE_MS). */
export const BRANCH_SETUP_LIMIT_SECONDS = 5 * 60;

/** Usual setup time; past it the row says it is slow and when it will be stopped. */
const SLOW_AFTER_SECONDS = 90;

/** What a row being set up says: the steps the server reports running, and the time so far. */
export function branchSetupLabel(
  steps: Array<{ label: string; state: string }> | undefined,
  elapsedSeconds: number,
): string {
  const running = (steps ?? []).filter((s) => s.state === 'running').map((s) => s.label.toLowerCase());
  const doing = running.length ? `Setting up ${running.join(' and ')}` : 'Starting setup';
  const secs = Math.max(0, Math.floor(elapsedSeconds));
  if (secs < SLOW_AFTER_SECONDS) return `${doing}… ${secs}s`;
  const left = Math.max(0, BRANCH_SETUP_LIMIT_SECONDS - secs);
  return left > 0
    ? `${doing}… ${secs}s, slower than usual; it is marked failed if not done in ${Math.ceil(left / 60)} min`
    : `${doing}… ${secs}s, past the limit; it is being marked failed`;
}

/** Whole seconds from an ISO time to `now` (never negative, 0 for a missing time). */
export function secondsSince(iso: string | null | undefined, now: number): number {
  if (!iso) return 0;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? Math.max(0, Math.floor((now - t) / 1000)) : 0;
}
