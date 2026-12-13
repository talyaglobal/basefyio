/**
 * Session limits written on the login roles of a project created from this release on (#450): a
 * statement that runs longer than a minute is cancelled, and a session that sits idle inside an
 * open transaction for five minutes is closed, so one runaway query or forgotten transaction
 * cannot hold locks and connections of the shared cluster.
 *
 * Role settings apply at login, so they bind the project's owner role and its read-only companion
 * (pooled connections included). A connection that sets its own `statement_timeout` (the API's
 * pools, imports, pg_dump / pg_restore, `SET statement_timeout` in a session) still decides for
 * itself. Roles of existing projects are untouched; scripts/set-role-timeouts.ts covers them later.
 */
export const ROLE_TIMEOUTS: ReadonlyArray<{ name: string; value: string }> = [
  { name: 'statement_timeout', value: '60s' },
  { name: 'idle_in_transaction_session_timeout', value: '5min' },
];

function quoteRole(role: string): string {
  return `"${role.replace(/"/g, '""')}"`;
}

/** `ALTER ROLE … SET` for the given settings (all of ROLE_TIMEOUTS by default). Idempotent. */
export function roleTimeoutStatements(role: string, settings = ROLE_TIMEOUTS): string[] {
  return settings.map((s) => `ALTER ROLE ${quoteRole(role)} SET ${s.name} = '${s.value}'`);
}

/**
 * The settings of ROLE_TIMEOUTS a role does not have yet, given its `pg_db_role_setting` entries
 * for all databases (`setdatabase = 0`, e.g. `['statement_timeout=30s']`). A value the owner
 * already chose, whatever it is, is left alone.
 */
export function missingRoleTimeouts(current: string[] | null | undefined): Array<{ name: string; value: string }> {
  const have = new Set((current ?? []).map((c) => c.split('=')[0].trim().toLowerCase()));
  return ROLE_TIMEOUTS.filter((s) => !have.has(s.name));
}

/** Reads one role's cluster-wide settings. */
export const ROLE_SETTINGS_SQL = `
SELECT s.setconfig
  FROM pg_roles r
  LEFT JOIN pg_db_role_setting s ON s.setrole = r.oid AND s.setdatabase = 0
 WHERE r.rolname = $1`;
