/**
 * Data access settings of a project: whether the REST data API serves it, whether new
 * `public` tables are granted to the API roles automatically, and whether new tables get
 * row-level security switched on by an event trigger.
 *
 * Pure: no connection, no Nest. The RLS bootstrap (`sql/rls-bootstrap.sql`) is rendered
 * through `renderRlsBootstrap`, and Settings → Data access applies `renderDataAccessSql`
 * on its own, so the create path and the settings path install the same statements.
 */

export interface DataAccessFlags {
  /** The REST data API (`/api/rest/v1`, `/api/rest/v1/collections`) serves this project. */
  dataApi: boolean;
  /** Default privileges grant new `public` tables and sequences to `anon` / `authenticated`. */
  autoGrantNewTables: boolean;
  /** An event trigger enables row-level security on every new `public` table. */
  rlsOnNewTables: boolean;
}

/** What every project had before the setting existed; existing rows keep it. */
export const DEFAULT_DATA_ACCESS: DataAccessFlags = {
  dataApi: true,
  autoGrantNewTables: true,
  rlsOnNewTables: false,
};

/** The project row's columns, as flags. Missing columns read as the defaults. */
export function dataAccessOf(row: {
  dataApiEnabled?: boolean | null;
  autoGrantNewTables?: boolean | null;
  rlsOnNewTables?: boolean | null;
}): DataAccessFlags {
  return {
    dataApi: row.dataApiEnabled ?? DEFAULT_DATA_ACCESS.dataApi,
    autoGrantNewTables: row.autoGrantNewTables ?? DEFAULT_DATA_ACCESS.autoGrantNewTables,
    rlsOnNewTables: row.rlsOnNewTables ?? DEFAULT_DATA_ACCESS.rlsOnNewTables,
  };
}

export function withDataAccessDefaults(
  partial?: Partial<DataAccessFlags> | null,
  base: DataAccessFlags = DEFAULT_DATA_ACCESS,
): DataAccessFlags {
  return {
    dataApi: partial?.dataApi ?? base.dataApi,
    autoGrantNewTables: partial?.autoGrantNewTables ?? base.autoGrantNewTables,
    rlsOnNewTables: partial?.rlsOnNewTables ?? base.rlsOnNewTables,
  };
}

/**
 * Least-privilege defaults for NEW projects (#315): new tables get row-level security and no
 * automatic grant to anon / authenticated. Used only while the deployment switch
 * SAFE_DATA_ACCESS_DEFAULTS is on; a create request may still choose otherwise.
 */
export const SAFE_NEW_PROJECT_DATA_ACCESS: DataAccessFlags = {
  dataApi: true,
  autoGrantNewTables: false,
  rlsOnNewTables: true,
};

/**
 * The per-deployment switch for #315 (`SAFE_DATA_ACCESS_DEFAULTS=on`), off by default. While it is
 * off nothing changes for anyone. While it is on: new projects start from
 * SAFE_NEW_PROJECT_DATA_ACCESS, and the platform's automatic grants to `authenticated` leave out
 * the table privileges row-level security does not govern (see AUTHENTICATED_TABLE_PRIVILEGES).
 * Grants that already exist are never revoked by the switch.
 */
export function safeDataAccessDefaultsEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const v = String(env.SAFE_DATA_ACCESS_DEFAULTS ?? '').trim().toLowerCase();
  return v === 'on' || v === '1' || v === 'true' || v === 'yes';
}

/** Data access flags for a project being created now. */
export function newProjectDataAccess(
  partial?: Partial<DataAccessFlags> | null,
  safe = safeDataAccessDefaultsEnabled(),
): DataAccessFlags {
  return withDataAccessDefaults(partial, safe ? SAFE_NEW_PROJECT_DATA_ACCESS : DEFAULT_DATA_ACCESS);
}

/** Options for rendering the data access statements. */
export interface DataAccessRenderOptions {
  /** Grant `authenticated` only SELECT, INSERT, UPDATE, DELETE on tables (the #315 switch). */
  reducedGrants?: boolean;
}

/** Table privileges the platform grants `authenticated` automatically. */
export function authenticatedTablePrivileges(reduced: boolean): string {
  return reduced
    ? 'SELECT, INSERT, UPDATE, DELETE'
    : 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER';
}

/** The privileges the explicit "tighten" action takes away from anon and authenticated. */
export const PRIVILEGES_OUTSIDE_RLS = 'TRUNCATE, REFERENCES, TRIGGER';

/**
 * The explicit, opt-in tightening of an existing project (#315), run only when a team owner or
 * admin asks for it: takes TRUNCATE (which row-level security does not govern), REFERENCES and
 * TRIGGER away from anon and authenticated on every `public` table that exists, and from the
 * default privileges for future tables. SELECT / INSERT / UPDATE / DELETE stay as they are, so
 * the data API keeps working. Idempotent.
 */
export function renderTightenGrantsSql(owner: string): string {
  assertOwner(owner);
  return [
    `REVOKE ${PRIVILEGES_OUTSIDE_RLS} ON ALL TABLES IN SCHEMA public FROM anon, authenticated;`,
    `ALTER DEFAULT PRIVILEGES FOR ROLE "${owner}" IN SCHEMA public
  REVOKE ${PRIVILEGES_OUTSIDE_RLS} ON TABLES FROM anon, authenticated;`,
  ].join('\n\n');
}

/** Name of the event trigger that enables RLS on new tables. */
export const RLS_ON_NEW_TABLES_TRIGGER = 'bf_rls_on_new_tables';
/** Schema that holds the trigger's function; not reachable by the API roles. */
export const DATA_ACCESS_SCHEMA = 'basefyio_internal';

const OWNER_RE = /^[a-z0-9_]+$/;

function assertOwner(owner: string): void {
  if (!OWNER_RE.test(owner)) throw new Error('Invalid project owner identifier');
}

/**
 * The statements that put a project's data access settings into its database.
 * Idempotent; runs as the database admin (the event trigger needs a superuser).
 *
 * - `autoGrantNewTables` adds or removes the `anon` / `authenticated` default privileges on
 *   `public` tables and sequences. `service_role` keeps its own in the bootstrap. Tables that
 *   already exist keep the grants they have: the setting is about new tables.
 * - `rlsOnNewTables` installs or drops the `ddl_command_end` event trigger.
 */
export function renderDataAccessSql(
  owner: string,
  flags: DataAccessFlags,
  opts: DataAccessRenderOptions = {},
): string {
  const parts: string[] = [renderDefaultGrantsSql(owner, flags.autoGrantNewTables, opts)];
  appendRlsTriggerSql(parts, owner, flags);
  return parts.join('\n\n');
}

/**
 * Only the default privileges part of the settings: what new `public` tables and
 * sequences grant to `anon` / `authenticated`. The owner may run these for itself, so a
 * ZIP restore (which runs as the project role) re-applies them after the replay (#318).
 */
export function renderDefaultGrantsSql(
  owner: string,
  autoGrantNewTables: boolean,
  opts: DataAccessRenderOptions = {},
): string {
  assertOwner(owner);
  const parts: string[] = [];
  if (autoGrantNewTables) {
    parts.push(
      `ALTER DEFAULT PRIVILEGES FOR ROLE "${owner}" IN SCHEMA public
  GRANT ${authenticatedTablePrivileges(!!opts.reducedGrants)} ON TABLES TO authenticated;`,
      `ALTER DEFAULT PRIVILEGES FOR ROLE "${owner}" IN SCHEMA public
  GRANT SELECT ON TABLES TO anon;`,
      `ALTER DEFAULT PRIVILEGES FOR ROLE "${owner}" IN SCHEMA public
  GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO authenticated;`,
    );
  } else {
    parts.push(
      `ALTER DEFAULT PRIVILEGES FOR ROLE "${owner}" IN SCHEMA public
  REVOKE SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON TABLES FROM anon, authenticated;`,
      `ALTER DEFAULT PRIVILEGES FOR ROLE "${owner}" IN SCHEMA public
  REVOKE USAGE, SELECT, UPDATE ON SEQUENCES FROM anon, authenticated;`,
    );
  }
  return parts.join('\n\n');
}

function appendRlsTriggerSql(parts: string[], owner: string, flags: DataAccessFlags): void {
  assertOwner(owner);
  if (flags.rlsOnNewTables) {
    parts.push(
      `CREATE SCHEMA IF NOT EXISTS ${DATA_ACCESS_SCHEMA};`,
      `REVOKE ALL ON SCHEMA ${DATA_ACCESS_SCHEMA} FROM PUBLIC;`,
      `CREATE OR REPLACE FUNCTION ${DATA_ACCESS_SCHEMA}.enable_rls_on_new_table()
RETURNS event_trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $bf_rls_fn$
DECLARE
  obj record;
BEGIN
  FOR obj IN
    SELECT * FROM pg_event_trigger_ddl_commands()
    WHERE object_type = 'table' AND schema_name = 'public'
  LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', obj.object_identity);
  END LOOP;
END;
$bf_rls_fn$;`,
      `REVOKE ALL ON FUNCTION ${DATA_ACCESS_SCHEMA}.enable_rls_on_new_table()
  FROM PUBLIC, anon, authenticated, service_role, "${owner}";`,
      `DO $bf_rls_trigger$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_event_trigger WHERE evtname = '${RLS_ON_NEW_TABLES_TRIGGER}') THEN
    CREATE EVENT TRIGGER ${RLS_ON_NEW_TABLES_TRIGGER} ON ddl_command_end
      WHEN TAG IN ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO')
      EXECUTE FUNCTION ${DATA_ACCESS_SCHEMA}.enable_rls_on_new_table();
  END IF;
END$bf_rls_trigger$;`,
    );
  } else {
    parts.push(
      `DO $bf_rls_trigger_off$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_event_trigger WHERE evtname = '${RLS_ON_NEW_TABLES_TRIGGER}') THEN
    DROP EVENT TRIGGER ${RLS_ON_NEW_TABLES_TRIGGER};
  END IF;
END$bf_rls_trigger_off$;`,
    );
  }
}

const AUTO_GRANT_SECTION = /^-- \{\{#autoGrant\}\}[^\n]*\n[\s\S]*?^-- \{\{\/autoGrant\}\}[^\n]*$/gm;
const SECTION_MARKER = /^-- \{\{[#/]autoGrant\}\}[^\n]*$/gm;
const DATA_ACCESS_PLACEHOLDER = /^-- %BF_DATA_ACCESS%[^\n]*$/m;

/**
 * Turn `sql/rls-bootstrap.sql` into the statements for one project.
 *
 * The template carries two things beyond `%BF_PROJECT_OWNER%`: a `-- {{#autoGrant}}` …
 * `-- {{/autoGrant}}` section (the grants on tables that already exist, kept only while
 * new tables are granted automatically, so re-running the bootstrap never re-grants tables
 * the owner took access away from) and the `-- %BF_DATA_ACCESS%` line, where
 * `renderDataAccessSql` goes.
 */
export function renderRlsBootstrap(
  template: string,
  owner: string,
  flags: DataAccessFlags,
  opts: DataAccessRenderOptions = {},
): string {
  assertOwner(owner);
  if (!DATA_ACCESS_PLACEHOLDER.test(template)) {
    throw new Error('rls-bootstrap.sql has no %BF_DATA_ACCESS% placeholder');
  }
  let sql = flags.autoGrantNewTables
    ? template.replace(AUTO_GRANT_SECTION, (section) =>
        opts.reducedGrants
          ? section.replace(
              new RegExp(`GRANT ${authenticatedTablePrivileges(false)}(\\s+ON ALL TABLES IN SCHEMA public TO authenticated;)`),
              (_m, rest: string) => `GRANT ${authenticatedTablePrivileges(true)}${rest}`,
            )
          : section,
      ).replace(SECTION_MARKER, '')
    : template.replace(AUTO_GRANT_SECTION, '');
  // A function replacement, so `$` sequences in the SQL are not read as patterns.
  const dataAccess = renderDataAccessSql(owner, flags, opts);
  sql = sql.replace(DATA_ACCESS_PLACEHOLDER, () => dataAccess);
  return sql.replace(/%BF_PROJECT_OWNER%/g, owner);
}
