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

const DEFAULT_STEPS: ProjectProvisioning['steps'] = [
  { key: 'database', label: 'Database', state: 'pending' },
  { key: 'authentication', label: 'Authentication', state: 'pending' },
  { key: 'api', label: 'API', state: 'pending' },
];

const DESCRIPTIONS: Record<string, string> = {
  database: 'PostgreSQL database, roles and row-level security',
  authentication: 'Sign-in realm and API keys',
  api: 'REST API and connection pooler',
};

/** Steps to list, with a description each; an older API without steps gets the default three. */
export function setupSteps(p: ProjectProvisioning | null | undefined) {
  const steps = p?.steps?.length ? p.steps : DEFAULT_STEPS;
  return steps.map((s) => ({ ...s, description: DESCRIPTIONS[s.key] ?? '' }));
}

/** "2 of 3 steps done". */
export function setupProgressLabel(p: ProjectProvisioning | null | undefined): string {
  const steps = setupSteps(p);
  const done = steps.filter((s) => s.state === 'done').length;
  return `${done} of ${steps.length} steps done`;
}

export function stepStateLabel(state: ProvisioningStepState): string {
  switch (state) {
    case 'running':
      return 'In progress';
    case 'done':
      return 'Done';
    case 'failed':
      return 'Failed';
    default:
      return 'Waiting';
  }
}

/** Seconds since the setup started, never negative; null without a start time. */
export function setupElapsedSeconds(p: ProjectProvisioning | null | undefined, now: number): number | null {
  if (!p?.startedAt) return null;
  const t = Date.parse(p.startedAt);
  if (!Number.isFinite(t)) return null;
  return Math.max(0, Math.floor((now - t) / 1000));
}
