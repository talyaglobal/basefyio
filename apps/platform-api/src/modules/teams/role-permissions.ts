import { ForbiddenException, Logger } from '@nestjs/common';
import type { PrismaClient, TeamMemberRole } from '@prisma/client';
import { coded } from '../../common/errors/coded';

/**
 * The per-role permission flags and their defaults, shared by the teams
 * service (which reads and edits them), the organization bootstrap (which
 * seeds them for a new personal organization), the backfill script and the
 * services that enforce them. One copy, so a new flag cannot be seeded in
 * one place and forgotten in another.
 */
export const PERM_KEYS = [
  'canRenameTeam', 'canInviteMembers', 'canRemoveMembers', 'canManageIntegrations',
  'canCreateProjects', 'canDeleteProjects', 'canRestoreProjects', 'canMoveProjects',
  'canResetDbPassword', 'canViewBilling', 'canManageBilling',
] as const;

export type PermissionKey = (typeof PERM_KEYS)[number];

export const ADMIN_DEFAULTS: Record<PermissionKey, boolean> = {
  canRenameTeam: true, canInviteMembers: true, canRemoveMembers: true, canManageIntegrations: true,
  canCreateProjects: true, canDeleteProjects: true, canRestoreProjects: true, canMoveProjects: true,
  canResetDbPassword: false, canViewBilling: true, canManageBilling: true,
};

export const MEMBER_DEFAULTS: Record<PermissionKey, boolean> = {
  canRenameTeam: false, canInviteMembers: false, canRemoveMembers: false, canManageIntegrations: false,
  canCreateProjects: true, canDeleteProjects: false, canRestoreProjects: false, canMoveProjects: false,
  canResetDbPassword: false, canViewBilling: false, canManageBilling: false,
};

type RolePermissionStore = Pick<PrismaClient, 'teamRolePermission'>;

/** Create the ADMIN and MEMBER rows with their defaults; rows that exist are left as they are. */
export async function ensureDefaultRolePermissions(db: RolePermissionStore, teamId: string): Promise<void> {
  for (const [role, defaults] of [['ADMIN', ADMIN_DEFAULTS], ['MEMBER', MEMBER_DEFAULTS]] as const) {
    await db.teamRolePermission.upsert({
      where: { teamId_role: { teamId, role } },
      update: {},
      create: { teamId, role, ...defaults },
    });
  }
}

/**
 * What the stored flags say for this role: the team's row when it has one,
 * the role defaults otherwise (the same ones the dashboard displays), and
 * always yes for an OWNER.
 */
export async function roleAllows(db: RolePermissionStore, teamId: string, role: TeamMemberRole, key: PermissionKey): Promise<boolean> {
  if (role === 'OWNER') return true;
  const row = await db.teamRolePermission.findUnique({ where: { teamId_role: { teamId, role } } });
  if (row) return (row as unknown as Record<string, unknown>)[key] === true;
  const defaults = role === 'ADMIN' ? ADMIN_DEFAULTS : MEMBER_DEFAULTS;
  return defaults[key];
}

/**
 * May this role see (or hand out) a project's credentials in clear: the database password, the
 * service key and the connection strings built from them? Owners and admins always; any other
 * role only with the credentials permission (`canResetDbPassword`, the one that gates rotating
 * them). One rule for revealing them in the dashboard and for pushing them to another service.
 */
export async function roleMayRevealCredentials(db: RolePermissionStore, teamId: string, role: TeamMemberRole): Promise<boolean> {
  if (role === 'OWNER' || role === 'ADMIN') return true;
  return roleAllows(db, teamId, role, 'canResetDbPassword');
}

/**
 * ORG_PERMISSIONS_ENFORCED decides how far the stored flags reach for the
 * actions that ignored them until now (creating, deleting, restoring and
 * moving projects; viewing and managing billing).
 *
 *   off     — exactly the old rules: owners and creators, nobody else
 *   log     — the flags grant what they promise; where they would take an
 *             action away, the denial is logged and the action allowed
 *   enforce — the flags grant and deny
 *
 * Unset means `log`: a week of logs says who would be denied before anyone is.
 */
export type PermissionMode = 'off' | 'log' | 'enforce';

export function permissionMode(): PermissionMode {
  const v = (process.env.ORG_PERMISSIONS_ENFORCED || 'log').trim().toLowerCase();
  return v === 'off' || v === 'enforce' ? v : 'log';
}

/**
 * PROJECT_ADMIN_ACTIONS_ENFORCED decides whether the project actions any team
 * member could do until now (renaming a project or changing its description,
 * exporting the whole project) need the project's
 * administrators: the OWNER, an ADMIN, the project's creator, or a role whose
 * stored canDeleteProjects flag says so (the rule deleting a backup and
 * deleting the project already follow).
 *
 *   off     — (default) the old rule: any member
 *   log     — allowed; a member who would be refused is logged
 *   enforce — refused with 403
 *
 * Its own switch, off by default: it takes actions away from members, which
 * ORG_PERMISSIONS_ENFORCED (the stored per-role flags) never covered.
 */
export function projectAdminMode(): PermissionMode {
  const v = (process.env.PROJECT_ADMIN_ACTIONS_ENFORCED || 'off').trim().toLowerCase();
  return v === 'log' || v === 'enforce' ? v : 'off';
}

/** OWNER, ADMIN, the project's creator, or a role granted canDeleteProjects. */
export async function isProjectAdmin(
  db: RolePermissionStore,
  input: { teamId: string; userId: string; role: TeamMemberRole; createdBy: string | null | undefined },
): Promise<boolean> {
  if (input.role === 'OWNER' || input.role === 'ADMIN') return true;
  if (input.createdBy && input.createdBy === input.userId) return true;
  return roleAllows(db, input.teamId, input.role, 'canDeleteProjects');
}

/** What `requireProjectAdmin` guards, as an id: the dashboard has a sentence for each. */
export type ProjectAdminAction = 'export' | 'rename';

/** Narrowing, as far as PROJECT_ADMIN_ACTIONS_ENFORCED reaches (see projectAdminMode). */
export async function requireProjectAdmin(
  db: RolePermissionStore,
  logger: Logger,
  input: { teamId: string; userId: string; role: TeamMemberRole; createdBy: string | null | undefined; action: string; actionId: ProjectAdminAction },
): Promise<void> {
  const mode = projectAdminMode();
  if (mode === 'off') return;
  if (await isProjectAdmin(db, input)) return;
  if (mode === 'log') {
    logger.warn(
      `Project action "${input.action}" would deny ${input.userId} (${input.role}) in team ${input.teamId} — PROJECT_ADMIN_ACTIONS_ENFORCED=log, allowed`,
    );
    return;
  }
  throw new ForbiddenException(
    coded('TEAM_ROLE_REQUIRED', `${input.action} needs the Owner or Admin role, or being the project creator`, { action: input.actionId }),
  );
}

/**
 * Widening: an action owners (or creators) could always do; the stored flag
 * may grant it to a role too. Off → nothing changes for anyone.
 */
export async function grantedByRole(db: RolePermissionStore, teamId: string, role: TeamMemberRole, key: PermissionKey): Promise<boolean> {
  if (permissionMode() === 'off') return false;
  return roleAllows(db, teamId, role, key);
}

/**
 * Narrowing: an action every member could do; the stored flag may now deny
 * it. In `log` mode the denial is recorded and the action goes ahead.
 */
export async function requireRolePermission(
  db: RolePermissionStore,
  logger: Logger,
  input: { teamId: string; userId: string; role: TeamMemberRole; key: PermissionKey },
): Promise<void> {
  const mode = permissionMode();
  if (mode === 'off') return;
  if (await roleAllows(db, input.teamId, input.role, input.key)) return;
  if (mode === 'log') {
    logger.warn(
      `Permission ${input.key} would deny ${input.userId} (${input.role}) in team ${input.teamId} — ORG_PERMISSIONS_ENFORCED=log, allowed`,
    );
    return;
  }
  throw new ForbiddenException(coded('ORGANIZATION_PERMISSION_REQUIRED', `Your role does not have the "${input.key}" permission in this organization`, { permission: input.key }));
}
