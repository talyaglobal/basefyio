import { HttpException } from '@nestjs/common';
import { codedBody, type CodedError } from './errors/coded';

/** HTTP 423 Locked (not in this Nest version's HttpStatus enum). */
export const HTTP_LOCKED = 423;

/**
 * A project a team member deactivated on purpose (#314).
 *
 * Deactivating from the dashboard and the idle sweep share one status, `PAUSED`; `deactivatedAt`
 * tells them apart (only the deliberate deactivation sets it, activation clears it). Both are opened
 * again by the next request the project would have answered (owner, 2026-12-24). The difference is the
 * plan slot: a sleeping project kept its slot, so its wake cannot be refused; a held one gave it back
 * (#406), so a request opens it only while the plan has a free slot. Until then, and while its
 * organization is suspended or about to move to a smaller plan, it stays closed and answers 423. The opening itself is in
 * `project-wake/project-wake.service.ts`.
 */
export interface ProjectHoldFields {
  status: string;
  deactivatedAt?: Date | string | null;
}

export const PROJECT_DEACTIVATED_MESSAGE =
  'This project is deactivated. The next request with one of its API keys activates it again, or a team member can do it from the dashboard.';

/** Why a request did not open a held project, in `details.reason` of the 423. */
export type ProjectClosedReason = 'plan_limit' | 'downgrade_scheduled' | 'organization_suspended' | 'sign_in_missing';

/** What the caller reads: why the project stays closed, and what opens it. */
export const PROJECT_CLOSED_MESSAGES: Record<ProjectClosedReason, string> = {
  plan_limit:
    'This project is deactivated, and this request could not activate it: its organization already uses every project its plan allows. ' +
    'Deactivate or delete another project, or upgrade the plan; the next request then activates this one.',
  downgrade_scheduled:
    'This project is deactivated, and this request could not activate it: its organization moves to a smaller plan at the end of its billing period. ' +
    'A team member can activate it from the dashboard.',
  organization_suspended:
    'This project is deactivated, and this request could not activate it: its organization is suspended. ' +
    'The owner of the organization finds the reason in the dashboard, under Billing.',
  sign_in_missing:
    'This project is deactivated, and this request could not activate it: its sign-in has to be set up again. ' +
    'A team member can activate it from the dashboard.',
};

/** True when the project is held: deactivated by a person, not merely asleep. */
export function isProjectHeld(project: ProjectHoldFields | null | undefined): boolean {
  if (!project) return false;
  if (project.status === 'DEACTIVATED') return true;
  return project.status === 'PAUSED' && project.deactivatedAt !== null && project.deactivatedAt !== undefined;
}

/** 423 Locked: the project exists, the key is valid, and the project stays closed. Made by projectDeactivated(). */
export class ProjectDeactivatedException extends HttpException {
  constructor(refusal: CodedError) {
    super(codedBody(refusal, { statusCode: HTTP_LOCKED, error: 'Locked' }), HTTP_LOCKED);
  }
}

export function projectDeactivated(reason?: ProjectClosedReason): ProjectDeactivatedException {
  const refusal: CodedError = {
    code: 'project_deactivated',
    message: reason ? PROJECT_CLOSED_MESSAGES[reason] : PROJECT_DEACTIVATED_MESSAGE,
    ...(reason ? { details: { reason } } : {}),
  };
  return new ProjectDeactivatedException(refusal);
}

export const PROJECT_ACTIVATING_MESSAGE = 'This project is being activated and is not ready yet. Repeat the request in a few seconds.';
export const PROJECT_ACTIVATING_RETRY_SECONDS = 5;

/** 503: a request is opening the project, but it is not ready yet. Worth repeating. Made by projectActivating(). */
export class ProjectActivatingException extends HttpException {
  constructor(refusal: CodedError) {
    super(codedBody(refusal, { statusCode: 503, error: 'Service Unavailable' }), 503);
  }
}

export function projectActivating(): ProjectActivatingException {
  const refusal: CodedError = {
    code: 'project_activating',
    message: PROJECT_ACTIVATING_MESSAGE,
    details: { retryAfterSeconds: PROJECT_ACTIVATING_RETRY_SECONDS },
  };
  return new ProjectActivatingException(refusal);
}

/** Prisma `where` for held projects, for sweeps that close what is still open. */
export const HELD_PROJECT_WHERE = {
  OR: [{ status: 'DEACTIVATED' as const }, { status: 'PAUSED' as const, deactivatedAt: { not: null } }],
};

/**
 * Prisma `where` for the projects that take a plan slot (#406): everything live except a held
 * project. A project a team member deactivated gives its slot back (nothing of it is deleted, and
 * activating it checks the limit again); a project the idle sweep put to sleep keeps its slot,
 * because a request wakes it. Deleted and legacy DEACTIVATED projects never counted. Preview
 * branches are excluded by the callers (`parentProjectId: null`).
 */
export const PLAN_SLOT_WHERE = {
  status: { notIn: ['DELETED' as const, 'DEACTIVATED' as const] },
  NOT: { status: 'PAUSED' as const, deactivatedAt: { not: null } },
};
