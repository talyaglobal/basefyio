/** Element ids on the members page that a link can land on. */
export const INTEGRATIONS_ANCHOR = 'integrations';
export const GITHUB_INTEGRATION_ANCHOR = 'integrations-github';

/** The anchor a hash asks for, when it is one of the integration sections. */
export function integrationAnchor(hash: string): string | null {
  const id = hash.replace(/^#/, '');
  return id === INTEGRATIONS_ANCHOR || id === GITHUB_INTEGRATION_ANCHOR ? id : null;
}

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
