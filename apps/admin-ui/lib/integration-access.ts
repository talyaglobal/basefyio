/** Shown to members who cannot connect integrations, instead of a button that leads nowhere. */
export const CONNECT_GITHUB_ASK_NOTE =
  'Ask an organization owner, or an admin with the Manage integrations permission, to connect GitHub.';

type RolePermissions = Record<string, Record<string, boolean> | undefined>;

/**
 * Owners always manage integrations; other roles follow the team's role permissions.
 * Unknown role or permissions (not loaded yet) means no access.
 */
export function canManageIntegrations(
  role: string | null | undefined,
  rolePermissions: RolePermissions | null | undefined,
): boolean {
  if (role === 'OWNER') return true;
  if (!role || !rolePermissions) return false;
  return rolePermissions[role]?.canManageIntegrations ?? false;
}
