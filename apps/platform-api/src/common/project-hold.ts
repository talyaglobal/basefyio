import { HttpException } from '@nestjs/common';

/** HTTP 423 Locked (not in this Nest version's HttpStatus enum). */
export const HTTP_LOCKED = 423;

/**
 * A project a team member deactivated on purpose (#314).
 *
 * Deactivating from the dashboard and the idle sweep share one status, `PAUSED`. The idle
 * sweep's sleep is a pause: the next request carrying the project's key wakes it. A
 * deactivation a person chose is a hold: the project stops answering (REST, auth, storage,
 * realtime) until a team member activates it again, as the dashboard's dialog promises.
 * The two are told apart by `deactivatedAt`, which only the deliberate deactivation sets
 * and activation clears.
 */
export interface ProjectHoldFields {
  status: string;
  deactivatedAt?: Date | string | null;
}

export const PROJECT_DEACTIVATED_MESSAGE =
  'This project is deactivated. A team member can activate it again from the dashboard.';

/** True when the project is held: deactivated by a person, not merely asleep. */
export function isProjectHeld(project: ProjectHoldFields | null | undefined): boolean {
  if (!project) return false;
  if (project.status === 'DEACTIVATED') return true;
  return project.status === 'PAUSED' && project.deactivatedAt !== null && project.deactivatedAt !== undefined;
}

/** 423 Locked: the project exists, the key is valid, and the project is on hold. */
export class ProjectDeactivatedException extends HttpException {
  constructor() {
    super(
      { statusCode: HTTP_LOCKED, error: 'Locked', code: 'project_deactivated', message: PROJECT_DEACTIVATED_MESSAGE },
      HTTP_LOCKED,
    );
  }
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
