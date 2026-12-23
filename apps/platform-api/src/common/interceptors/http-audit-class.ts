/**
 * What an HTTP request means for the audit log: how serious it is, which domain event it is, and which
 * resource it touched. The access log used to record every success as LOW and every failure as HIGH, so
 * a permanent project deletion looked like a page view and a failed GET looked like an attack.
 */

export type AuditSeverity = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export interface HttpAuditClass {
  severity: AuditSeverity;
  /** A stable name for the domain event, when the route is one we recognise; null for plain access. */
  event: string | null;
  resourceType: string;
  resourceId: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The noun after `/projects/:id/` mapped to the resource it manages. */
const PROJECT_SUB_RESOURCE: Record<string, string> = {
  storage: 'storage',
  branches: 'branch',
  auth: 'auth_config',
  database: 'database',
  'db-extra-roles': 'database_role',
  'db-readonly-role': 'database_role',
  'db-password': 'database_password',
  'db-readonly-password': 'database_password',
  tables: 'table_data',
  sql: 'sql',
  extensions: 'extension',
};

function segments(path: string): string[] {
  const parts = path.split('?')[0].split('/').filter(Boolean);
  return parts[0] === 'api' ? parts.slice(1) : parts;
}

/** Events that always matter, whatever their status. `match` runs on the path segments after `/api`. */
const SENSITIVE: Array<{ method: string; match: (p: string[], query: URLSearchParams) => boolean; event: string; severity: AuditSeverity; resourceType?: string }> = [
  { method: 'DELETE', match: (p) => p[0] === 'projects' && p[2] === 'permanent', event: 'project.deleted.permanent', severity: 'CRITICAL', resourceType: 'project' },
  { method: 'DELETE', match: (p) => p[0] === 'projects' && p.length === 2, event: 'project.deleted', severity: 'HIGH', resourceType: 'project' },
  { method: 'POST', match: (p) => p[0] === 'projects' && p[2] === 'deactivate', event: 'project.deactivated', severity: 'HIGH', resourceType: 'project' },
  { method: 'POST', match: (p) => p[0] === 'projects' && p[2] === 'reactivate', event: 'project.reactivated', severity: 'MEDIUM', resourceType: 'project' },
  { method: 'POST', match: (p) => p[0] === 'account' && p[1] === 'api-tokens' && p[p.length - 1] === 'roll', event: 'api_token.rolled', severity: 'HIGH', resourceType: 'api_token' },
  { method: 'DELETE', match: (p) => p[0] === 'account' && p[1] === 'api-tokens' && p.length >= 3, event: 'api_token.revoked', severity: 'HIGH', resourceType: 'api_token' },
  { method: 'PATCH', match: (p) => p[0] === 'projects' && (p[2] === 'db-password' || p[2] === 'db-readonly-password'), event: 'project.db_password.reset', severity: 'HIGH', resourceType: 'database_password' },
  { method: 'PATCH', match: (p) => p[0] === 'projects' && p[2] === 'db-extra-roles' && p[4] === 'password', event: 'database_role.password_rotated', severity: 'HIGH', resourceType: 'database_role' },
  { method: 'DELETE', match: (p) => p[0] === 'projects' && p[2] === 'db-extra-roles', event: 'database_role.dropped', severity: 'HIGH', resourceType: 'database_role' },
  { method: 'POST', match: (p) => p[0] === 'projects' && p[2] === 'db-extra-roles', event: 'database_role.created', severity: 'MEDIUM', resourceType: 'database_role' },
  { method: 'PUT', match: (p) => p[0] === 'projects' && p[2] === 'auth' && p[3] === 'config', event: 'auth_config.updated', severity: 'HIGH', resourceType: 'auth_config' },
  { method: 'POST', match: (p) => p[0] === 'auth' && (p[1] === 'change-password' || p[1] === 'reset-password'), event: 'user.password.changed', severity: 'HIGH', resourceType: 'user' },
  { method: 'POST', match: (p) => p[0] === 'auth' && p[1] === 'logout-all', event: 'user.sessions.ended', severity: 'HIGH', resourceType: 'user' },
  // The mobile app: the last step of its sign-in, and signing one of the user's devices out.
  { method: 'POST', match: (p) => p[0] === 'auth' && p[1] === 'mobile' && p[2] === 'exchange', event: 'user.device.signed_in', severity: 'MEDIUM', resourceType: 'device' },
  { method: 'DELETE', match: (p) => p[0] === 'mobile' && p[1] === 'v1' && p[2] === 'devices' && p.length === 4, event: 'user.device.signed_out', severity: 'MEDIUM', resourceType: 'device' },
  { method: 'PUT', match: (p) => p[0] === 'projects' && p[2] === 'extensions', event: 'extension.changed', severity: 'MEDIUM', resourceType: 'extension' },
  { method: 'POST', match: (p) => p[0] === 'projects' && p[2] === 'extensions', event: 'extension.changed', severity: 'MEDIUM', resourceType: 'extension' },
  // Teams: invitations, roles, membership and ownership are the events an admin looks for (#428).
  { method: 'POST', match: (p) => p[0] === 'teams' && p[2] === 'invites' && p.length === 3, event: 'team.invite.created', severity: 'MEDIUM', resourceType: 'team' },
  { method: 'POST', match: (p) => p[0] === 'teams' && p[1] === 'invites' && p[3] === 'accept', event: 'team.invite.accepted', severity: 'MEDIUM', resourceType: 'team' },
  { method: 'POST', match: (p) => p[0] === 'teams' && p[1] === 'invites' && p[3] === 'decline', event: 'team.invite.declined', severity: 'MEDIUM', resourceType: 'team' },
  { method: 'DELETE', match: (p) => p[0] === 'teams' && p[2] === 'invites' && p.length === 4, event: 'team.invite.cancelled', severity: 'MEDIUM', resourceType: 'team' },
  { method: 'POST', match: (p) => p[0] === 'teams' && p[2] === 'invites' && p[4] === 'reinvite', event: 'team.invite.resent', severity: 'MEDIUM', resourceType: 'team' },
  { method: 'PATCH', match: (p) => p[0] === 'teams' && p[2] === 'members' && p[4] === 'role', event: 'team.member.role_changed', severity: 'HIGH', resourceType: 'team' },
  { method: 'DELETE', match: (p) => p[0] === 'teams' && p[2] === 'members' && p.length === 4, event: 'team.member.removed', severity: 'HIGH', resourceType: 'team' },
  { method: 'POST', match: (p) => p[0] === 'teams' && p[2] === 'transfer-ownership', event: 'team.ownership.transferred', severity: 'HIGH', resourceType: 'team' },
  { method: 'PUT', match: (p) => p[0] === 'teams' && p[2] === 'role-permissions', event: 'team.role_permissions.changed', severity: 'HIGH', resourceType: 'team' },
  // Careers (root console): erasing an applicant's data, purging expired applications, publishing a role.
  { method: 'DELETE', match: (p) => p[0] === 'admin' && p[1] === 'careers' && p[2] === 'applications' && p.length === 4, event: 'careers.application.deleted', severity: 'HIGH', resourceType: 'job_application' },
  { method: 'POST', match: (p) => p[0] === 'admin' && p[1] === 'careers' && p[2] === 'applications' && p[3] === 'purge-expired', event: 'careers.applications.purged', severity: 'HIGH', resourceType: 'job_application' },
  { method: 'POST', match: (p) => p[0] === 'admin' && p[1] === 'careers' && p[2] === 'postings' && p[4] === 'publish', event: 'careers.posting.published', severity: 'MEDIUM', resourceType: 'job_posting' },
  // Root console: marking an organization internal removes it from the customer KPIs.
  { method: 'PATCH', match: (p) => p[0] === 'admin' && p[1] === 'console' && p[2] === 'teams' && p[4] === 'internal', event: 'team.internal.changed', severity: 'MEDIUM', resourceType: 'team' },
  // Data Engine: a hard delete of one document (`?purge=true`), vector included. `/v1/projects/:id/data/:entity/:docId`.
  { method: 'DELETE', match: (p, q) => p[0] === 'v1' && p[1] === 'projects' && p[3] === 'data' && p.length === 6 && q.get('purge') === 'true', event: 'data.document.purged', severity: 'HIGH', resourceType: 'data_document' },
  // Data Engine: renaming an entity changes the API path of its documents. `/v1/projects/:id/entities/:entity/rename`.
  { method: 'POST', match: (p) => p[0] === 'v1' && p[1] === 'projects' && p[3] === 'entities' && p.length === 6 && p[5] === 'rename', event: 'data.entity.renamed', severity: 'MEDIUM', resourceType: 'data_entity' },
];

export function classifyHttpAudit(input: {
  method: string;
  path: string;
  /** The query string, when `path` was recorded without it. */
  query?: string;
  success: boolean;
  statusCode?: number | null;
}): HttpAuditClass {
  const method = (input.method || '').toUpperCase();
  const parts = segments(input.path);
  const readOnly = method === 'GET' || method === 'HEAD';
  const status = input.statusCode ?? (input.success ? 200 : 500);

  const resourceId = parts.find((p) => UUID.test(p)) ?? null;
  let resourceType = parts[0] ?? 'system';
  if (parts[0] === 'projects' && parts.length >= 3) {
    resourceType = PROJECT_SUB_RESOURCE[parts[2]] ?? 'project';
  }

  const sensitive = SENSITIVE.find((s) => s.method === method && s.match(parts, new URLSearchParams(input.query ?? input.path.split('?')[1] ?? '')));
  if (sensitive) {
    // A refused attempt at a sensitive action is at least as serious as the action itself.
    return {
      severity: sensitive.severity,
      event: input.success ? sensitive.event : `${sensitive.event}.failed`,
      resourceType: sensitive.resourceType ?? resourceType,
      resourceId,
    };
  }

  let severity: AuditSeverity;
  if (input.success) {
    severity = readOnly ? 'LOW' : 'MEDIUM';
  } else if (status === 401 || status === 403) {
    // A refused read is worth a look; a refused write is an attempt at something.
    severity = readOnly ? 'MEDIUM' : 'HIGH';
  } else if (status >= 500) {
    severity = readOnly ? 'MEDIUM' : 'HIGH';
  } else {
    // 400, 404, 409, 422 ...: a mistake, not an attack.
    severity = readOnly ? 'LOW' : 'MEDIUM';
  }
  return { severity, event: null, resourceType, resourceId };
}
