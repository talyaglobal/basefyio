import { banEnd } from './ban-end';

/**
 * SQL and row mapping for the `auth.users` mirror table (#328).
 *
 * A project's end users live in its Keycloak realm, not in its database, so an
 * application moved from a Supabase project found no `auth.users` to point its
 * foreign keys, triggers (`handle_new_user`) and policies at. With the
 * per-project switch on, the platform keeps a copy of the realm's users in
 * `auth.users`: one row per user, written on sign-up, profile change and
 * deletion, and filled in full by a backfill.
 *
 * The table carries Supabase's column names (the same shape the Supabase
 * importer's stub uses), so an imported table is reused as it is. The API roles
 * (`anon`, `authenticated`) get no access; `service_role` may read it. The
 * platform is the only writer: anything written to it by hand is overwritten on
 * the user's next change.
 */

export const AUTH_USERS_COLUMNS: Array<[name: string, type: string]> = [
  ['id', 'uuid'],
  ['email', 'text'],
  ['phone', 'text'],
  ['role', "text DEFAULT 'authenticated'"],
  ['aud', "text DEFAULT 'authenticated'"],
  ['created_at', 'timestamptz DEFAULT now()'],
  ['updated_at', 'timestamptz'],
  ['last_sign_in_at', 'timestamptz'],
  ['email_confirmed_at', 'timestamptz'],
  ['phone_confirmed_at', 'timestamptz'],
  ['confirmed_at', 'timestamptz'],
  ['banned_until', 'timestamptz'],
  ['deleted_at', 'timestamptz'],
  ['is_sso_user', 'boolean DEFAULT false'],
  ['is_anonymous', 'boolean DEFAULT false'],
  ['raw_user_meta_data', "jsonb DEFAULT '{}'::jsonb"],
  ['raw_app_meta_data', "jsonb DEFAULT '{}'::jsonb"],
];

/** What kind of relation `auth.users` is now: absent, a table, or something else (view, ...). */
export const AUTH_USERS_KIND_SQL = `
  SELECT c.relkind::text AS kind
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'auth' AND c.relname = 'users'`;

/**
 * The state of an existing `auth.users` in one catalog read, without locking it:
 * its columns, and whether the grants are as `ensureAuthUsersStatements` sets
 * them (no access for PUBLIC / `anon` / `authenticated`, SELECT for
 * `service_role`). One row per column; no rows when the table is absent.
 */
export const AUTH_USERS_STATE_SQL = `
  SELECT a.attname::text AS column_name,
         (
           NOT EXISTS (
             SELECT 1 FROM pg_roles r
              WHERE r.rolname IN ('anon', 'authenticated')
                AND has_table_privilege(r.oid, c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
           )
           AND NOT EXISTS (
             SELECT 1 FROM aclexplode(COALESCE(c.relacl, acldefault('r', c.relowner))) x WHERE x.grantee = 0
           )
           AND NOT EXISTS (
             SELECT 1 FROM pg_roles r
              WHERE r.rolname = 'service_role'
                AND NOT (has_table_privilege(r.oid, c.oid, 'SELECT') AND has_schema_privilege(r.oid, n.oid, 'USAGE'))
           )
         ) AS grants_ok
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
   WHERE n.nspname = 'auth' AND c.relname = 'users'`;

/**
 * Statements that create the table, or complete an existing one (an imported
 * stub may lack columns), and set its grants. Idempotent. Only for a table or
 * nothing: the caller refuses a view, which cannot be the target of a key.
 *
 * `existing` is the table's current columns (null: no table). When given, only
 * missing columns are added: `ALTER TABLE … ADD COLUMN IF NOT EXISTS` takes an
 * ACCESS EXCLUSIVE lock even when the column is there, which would stall every
 * query and foreign key check on the table behind it. Without it every column
 * is named (`IF NOT EXISTS`), for callers that know nothing about the table.
 */
export function ensureAuthUsersStatements(existing?: ReadonlySet<string> | null): string[] {
  const create = `CREATE TABLE IF NOT EXISTS auth.users (
    id uuid PRIMARY KEY,
    ${AUTH_USERS_COLUMNS.filter(([n]) => n !== 'id')
      .map(([n, t]) => `${n} ${t}`)
      .join(',\n    ')}
  )`;
  // A table this creates has every column already; an existing one gets only what it lacks.
  const add = AUTH_USERS_COLUMNS.filter(([n]) => n !== 'id' && existing !== null && !existing?.has(n)).map(
    ([n, t]) => `ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS ${n} ${t}`,
  );
  const grants = [
    `REVOKE ALL ON auth.users FROM PUBLIC`,
    // The API roles exist on every bootstrapped project; on one that is not bootstrapped
    // the revoke/grant is skipped instead of failing the whole setup.
    `DO $$ BEGIN
       IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN EXECUTE 'REVOKE ALL ON auth.users FROM anon'; END IF;
       IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN EXECUTE 'REVOKE ALL ON auth.users FROM authenticated'; END IF;
       IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
         EXECUTE 'GRANT USAGE ON SCHEMA auth TO service_role';
         EXECUTE 'GRANT SELECT ON auth.users TO service_role';
       END IF;
     END $$`,
    `COMMENT ON TABLE auth.users IS 'Copy of this project''s end users, kept by basefyio from its auth service. Read-only: changes made here are overwritten.'`,
  ];
  if (existing) return [...add, ...grants];
  return ['CREATE SCHEMA IF NOT EXISTS auth', create, ...add, ...grants];
}

/** The columns `upsertAuthUsersSql` writes, in parameter order. */
export const UPSERT_COLUMNS = [
  'id',
  'email',
  'phone',
  'created_at',
  'updated_at',
  'email_confirmed_at',
  'phone_confirmed_at',
  'confirmed_at',
  'banned_until',
  'deleted_at',
  'is_sso_user',
  'is_anonymous',
  'raw_user_meta_data',
  'raw_app_meta_data',
] as const;

/**
 * One multi-row upsert. Confirmation times already stored are kept (Keycloak
 * only knows *whether* an address is confirmed, not when). Rows that did not
 * change are not rewritten, so `UPDATE` triggers fire only on real changes.
 */
export function upsertAuthUsersSql(rowCount: number): string {
  const n = UPSERT_COLUMNS.length;
  const values = Array.from({ length: rowCount }, (_, r) =>
    `(${UPSERT_COLUMNS.map((c, i) => {
      const p = `$${r * n + i + 1}`;
      if (c === 'id') return `${p}::uuid`;
      if (c === 'raw_user_meta_data' || c === 'raw_app_meta_data') return `${p}::jsonb`;
      if (c === 'is_sso_user' || c === 'is_anonymous') return `${p}::boolean`;
      if (c === 'email' || c === 'phone') return `${p}::text`;
      return `${p}::timestamptz`;
    }).join(', ')})`,
  ).join(',\n  ');
  const keep = (c: string) => `${c} = CASE WHEN EXCLUDED.${c} IS NULL THEN NULL ELSE COALESCE(auth.users.${c}, EXCLUDED.${c}) END`;
  const updatable = UPSERT_COLUMNS.filter((c) => c !== 'id' && c !== 'created_at');
  const sets = updatable.map((c) =>
    c === 'email_confirmed_at' || c === 'phone_confirmed_at' || c === 'confirmed_at' ? keep(c) : `${c} = EXCLUDED.${c}`,
  );
  const compared = updatable.filter((c) => c !== 'updated_at');
  return `INSERT INTO auth.users (${UPSERT_COLUMNS.join(', ')})
VALUES
  ${values}
ON CONFLICT (id) DO UPDATE SET
  ${sets.join(',\n  ')}
WHERE (${compared.map((c) => `auth.users.${c}`).join(', ')}) IS DISTINCT FROM (${compared
    .map((c) =>
      c === 'email_confirmed_at' || c === 'phone_confirmed_at' || c === 'confirmed_at'
        ? `CASE WHEN EXCLUDED.${c} IS NULL THEN NULL ELSE COALESCE(auth.users.${c}, EXCLUDED.${c}) END`
        : `EXCLUDED.${c}`,
    )
    .join(', ')})`;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function attr(user: KeycloakUserLike, name: string): string | undefined {
  const raw = user.attributes?.[name];
  const v = Array.isArray(raw) ? raw[0] : raw;
  return typeof v === 'string' && v !== '' ? v : undefined;
}

function jsonAttr(user: KeycloakUserLike, name: string): Record<string, unknown> {
  const text = attr(user, name);
  if (!text) return {};
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export interface KeycloakUserLike {
  id?: string;
  email?: string;
  username?: string;
  firstName?: string;
  lastName?: string;
  enabled?: boolean;
  emailVerified?: boolean;
  createdTimestamp?: number;
  federationLink?: string;
  attributes?: Record<string, unknown>;
}

/** A ban with an end shows that end; an account disabled without one is banned for good, as Supabase writes it. */
function bannedUntil(user: KeycloakUserLike, now: Date): string {
  const end = banEnd(attr(user, 'banned_until'), now.getTime());
  return end !== null && Number.isFinite(end) ? new Date(end).toISOString() : 'infinity';
}

/**
 * The `auth.users` row for one Keycloak user, as parameters in
 * `UPSERT_COLUMNS` order; null for a user whose id is not a uuid (the column
 * is uuid, as Supabase schemas expect).
 */
export function authUserRow(user: KeycloakUserLike, now: Date = new Date()): unknown[] | null {
  if (!user?.id || !UUID_RE.test(user.id)) return null;
  const anonymous = attr(user, 'is_anonymous') === 'true';
  const email = anonymous ? null : (user.email ?? null);
  const phone = attr(user, 'phoneNumber') ?? null;
  const confirmed = user.emailVerified === true && !!email ? now.toISOString() : null;
  const phoneConfirmed = phone && attr(user, 'phoneVerified') === 'true' ? now.toISOString() : null;
  const userMeta = jsonAttr(user, 'user_metadata');
  // Supabase apps read names from raw_user_meta_data; Keycloak keeps them as profile fields.
  const meta: Record<string, unknown> = { ...userMeta };
  if (user.email && meta.email === undefined && !anonymous) meta.email = user.email;
  if (user.firstName && meta.first_name === undefined && !anonymous) meta.first_name = user.firstName;
  if (user.lastName && meta.last_name === undefined && !anonymous) meta.last_name = user.lastName;
  const appMeta = jsonAttr(user, 'app_metadata');
  const values: Record<(typeof UPSERT_COLUMNS)[number], unknown> = {
    id: user.id.toLowerCase(),
    email,
    phone,
    created_at: typeof user.createdTimestamp === 'number' ? new Date(user.createdTimestamp).toISOString() : now.toISOString(),
    updated_at: now.toISOString(),
    email_confirmed_at: confirmed,
    phone_confirmed_at: phoneConfirmed,
    confirmed_at: confirmed ?? phoneConfirmed,
    banned_until: user.enabled === false ? bannedUntil(user, now) : null,
    deleted_at: null,
    is_sso_user: false,
    is_anonymous: anonymous,
    raw_user_meta_data: JSON.stringify(meta),
    raw_app_meta_data: JSON.stringify(appMeta),
  };
  return UPSERT_COLUMNS.map((c) => values[c]);
}
