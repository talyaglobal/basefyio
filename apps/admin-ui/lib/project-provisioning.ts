import type { ProjectProvisioning, ProvisioningStepState } from './types';

/** Async create (#331): how the dashboard reads a project's setup. Pure. */

export const PROVISIONING_POLL_MS = 2000;

export function isSettingUp(status: string | null | undefined): boolean {
  return status === 'PROVISIONING';
}

export function setupFailed(status: string | null | undefined): boolean {
  return status === 'FAILED';
}

/** The project page shows the setup view instead of its tabs for these statuses. */
export function showsSetupView(status: string | null | undefined): boolean {
  return isSettingUp(status) || setupFailed(status);
}

const DEFAULT_STEPS = [
  { key: 'database', state: 'pending' },
  { key: 'authentication', state: 'pending' },
  { key: 'api', state: 'pending' },
] as const satisfies ReadonlyArray<Pick<ProjectProvisioning['steps'][number], 'key' | 'state'>>;

/**
 * The steps to list; an older API without steps gets the default three. Their words are messages of
 * `projectsSetup.steps`. `label` is the API's own English name, for a step the catalog does not know.
 */
export function setupSteps(p: ProjectProvisioning | null | undefined): Array<{
  key: ProjectProvisioning['steps'][number]['key'];
  label?: string;
  state: ProvisioningStepState;
}> {
  return p?.steps?.length ? p.steps : [...DEFAULT_STEPS];
}

/** How many of the steps are done. */
export function setupProgress(p: ProjectProvisioning | null | undefined): { done: number; total: number } {
  const steps = setupSteps(p);
  return { done: steps.filter((s) => s.state === 'done').length, total: steps.length };
}

/** Seconds since the setup started, never negative; null without a start time. */
export function setupElapsedSeconds(p: ProjectProvisioning | null | undefined, now: number): number | null {
  if (!p?.startedAt) return null;
  const t = Date.parse(p.startedAt);
  if (!Number.isFinite(t)) return null;
  return Math.max(0, Math.floor((now - t) / 1000));
}
