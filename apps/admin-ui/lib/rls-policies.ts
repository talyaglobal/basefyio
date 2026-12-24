/**
 * Row-level security policies — client types, templates and the expressions
 * they expand to. The SQL that actually runs is always produced by the API
 * (dry run), so nothing here renders DDL; templates only fill the form.
 */

import type { ColumnInfo } from './types';

// Written out instead of Translator<...>: platform-api's specs import this file, and they have neither the
// '@/' alias of the dashboard nor next-intl. The dashboard's own `t` of the namespace fits this shape.
type TextKey =
  | 'exposure.both' | 'exposure.anon' | 'exposure.user'
  | 'banner.title' | 'banner.confirmNoPolicies' | 'banner.confirmPolicies'
  | 'grant.one' | 'grant.two' | 'ownerColumnType';
type Texts = (key: TextKey, values?: Record<string, string | number>) => string;

export type RlsPolicyCommand = 'ALL' | 'SELECT' | 'INSERT' | 'UPDATE' | 'DELETE';
export type RlsPolicyRole = 'anon' | 'authenticated' | 'service_role' | 'public';

export const RLS_POLICY_COMMANDS: RlsPolicyCommand[] = ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'ALL'];

export interface RlsPolicy {
  name: string;
  command: RlsPolicyCommand;
  permissive: boolean;
  roles: string[];
  using: string | null;
  withCheck: string | null;
}

export interface RlsPolicyTable {
  schema: string;
  name: string;
  rlsEnabled: boolean;
  rlsForced: boolean;
  /** Table privileges of the public key (anon) and signed-in users; absent on older servers. */
  access?: { anonRead: boolean; anonWrite: boolean; authenticatedRead: boolean; authenticatedWrite: boolean };
  policies: RlsPolicy[];
}

/**
 * What anyone can do on a table whose row-level security is off, in words, or
 * null when nothing is exposed (#251). With RLS off a privilege covers every row.
 */
export function exposureWarning(t: RlsPolicyTable, text: Texts): string | null {
  if (t.rlsEnabled || !t.access) return null;
  const { anonRead, anonWrite, authenticatedRead, authenticatedWrite } = t.access;
  const anon = anonRead && anonWrite ? 'both' : anonRead ? 'read' : anonWrite ? 'change' : null;
  // Signed-in users: only what the public key cannot already do.
  const userRead = authenticatedRead && !anonRead;
  const userWrite = authenticatedWrite && !anonWrite;
  const user = userRead && userWrite ? 'both' : userWrite ? 'change' : userRead ? 'read' : null;
  if (anon && user) return text('exposure.both', { anon, user });
  if (anon) return text('exposure.anon', { anon });
  if (user) return text('exposure.user', { user });
  return null;
}

/**
 * The inline banner on the Data screen for a table whose RLS is off and whose grants expose it (#32): null when
 * RLS is on or nothing is exposed. `confirm` is the text of the one-click "Enable RLS" confirmation; with no
 * policies yet, switching RLS on closes the table to the public key, which the dialog says before it happens.
 */
export function rlsOffBanner(t: RlsPolicyTable, text: Texts): { title: string; detail: string; confirm: string } | null {
  const detail = exposureWarning(t, text);
  if (!detail) return null;
  return {
    title: text('banner.title', { table: t.name }),
    detail,
    confirm:
      t.policies.length === 0
        ? text('banner.confirmNoPolicies')
        : text('banner.confirmPolicies', { count: t.policies.length }),
  };
}

/**
 * A policy does nothing for a role that has no table privilege (#393). Says
 * which roles lack it and the GRANT that gives it, or null when nothing is
 * known to be missing. The API reports INSERT, UPDATE and DELETE together as
 * "write", so a write policy is flagged only when the role has none of them.
 */
export function missingGrantWarning(
  t: RlsPolicyTable,
  command: RlsPolicyCommand,
  roles: readonly string[],
  text: Texts,
): { message: string; sql: string } | null {
  if (!t.access) return null;
  const { anonRead, anonWrite, authenticatedRead, authenticatedWrite } = t.access;
  const held = {
    anon: { read: anonRead, write: anonWrite },
    authenticated: { read: authenticatedRead, write: authenticatedWrite },
  };
  const target = `${quoteIdent(t.schema)}.${quoteIdent(t.name)}`;
  const lacking: { role: string; privileges: string }[] = [];
  const statements: string[] = [];
  for (const role of ['anon', 'authenticated'] as const) {
    if (!roles.includes(role)) continue;
    const { read, write } = held[role];
    const needed: string[] = [];
    if (!read && (command === 'SELECT' || command === 'ALL')) needed.push('SELECT');
    if (!write && command !== 'SELECT') {
      needed.push(...(command === 'ALL' ? ['INSERT', 'UPDATE', 'DELETE'] : [command]));
    }
    if (!needed.length) continue;
    lacking.push({ role, privileges: needed.join(', ') });
    statements.push(`GRANT ${needed.join(', ')} ON ${target} TO ${role};`);
  }
  if (!lacking.length) return null;
  const [first, second] = lacking;
  return {
    message: second
      ? text('grant.two', { ...first, secondRole: second.role, secondPrivileges: second.privileges })
      : text('grant.one', first),
    sql: statements.join('\n'),
  };
}

/** Which auth.* helpers the project database carries. */
export interface RlsHelpers {
  uid: 'text' | 'uuid' | null;
  jwt: boolean;
  role: boolean;
  email: boolean;
  uidReadsLegacyClaimKey: boolean;
}

export interface RlsPoliciesOverview {
  tables: RlsPolicyTable[];
  helpers: RlsHelpers;
  roles: RlsPolicyRole[];
}

export interface RlsPolicyInput {
  table: string;
  name: string;
  command: RlsPolicyCommand;
  roles: RlsPolicyRole[];
  permissive?: boolean;
  using?: string;
  withCheck?: string;
}

export interface RlsMutationOptions {
  dryRun?: boolean;
  check?: boolean;
}

export interface RlsMutationResult {
  sql: string;
  applied: boolean;
  checked: boolean;
  message: string;
}

/** Commands whose policy takes a USING expression. */
export function commandTakesUsing(command: RlsPolicyCommand): boolean {
  return command !== 'INSERT';
}

/** Commands whose policy may take a WITH CHECK expression. */
export function commandTakesWithCheck(command: RlsPolicyCommand): boolean {
  return command === 'INSERT' || command === 'UPDATE' || command === 'ALL';
}

const quoteIdent = (name: string) => `"${name.replace(/"/g, '""')}"`;

/**
 * "This row belongs to the signed-in user", written to match the helper the
 * database actually has: a text auth.uid(), a uuid one, or none at all.
 */
export function ownerExpression(helpers: RlsHelpers, column: Pick<ColumnInfo, 'name' | 'type'>): string {
  const col = quoteIdent(column.name);
  const uuidColumn = /^uuid$/i.test(column.type);
  if (helpers.uid === 'uuid') return uuidColumn ? `auth.uid() = ${col}` : `auth.uid()::text = ${col}`;
  if (helpers.uid === 'text') return uuidColumn ? `auth.uid() = ${col}::text` : `auth.uid() = ${col}`;
  return `(current_setting('request.jwt.claims', true)::jsonb ->> 'sub') = ${col}::text`;
}

/** "This row's email column is the signed-in user's email". */
export function emailExpression(helpers: RlsHelpers, column: Pick<ColumnInfo, 'name'>): string {
  const col = quoteIdent(column.name);
  return helpers.jwt
    ? `(auth.jwt() ->> 'email') = ${col}`
    : `(current_setting('request.jwt.claims', true)::jsonb ->> 'email') = ${col}`;
}

export const OWNER_COLUMN_CANDIDATES = ['user_id', 'owner_id', 'owner', 'created_by', 'author_id', 'creator_id', 'uid', 'user'];
export const EMAIL_COLUMN_CANDIDATES = ['email', 'user_email', 'owner_email'];

export function pickColumn(columns: ColumnInfo[], candidates: string[]): ColumnInfo | undefined {
  for (const name of candidates) {
    const hit = columns.find((c) => c.name.toLowerCase() === name);
    if (hit) return hit;
  }
  return undefined;
}

type TemplateExpression = 'true' | 'owner' | 'email' | null;

export interface RlsPolicyTemplate {
  /** Also the key of its label and description: `rlsPolicies.templates.<id>`. */
  id: 'public_read' | 'authenticated_read' | 'own_select' | 'own_insert' | 'own_update' | 'own_delete' | 'own_all' | 'email_match';
  command: RlsPolicyCommand;
  roles: RlsPolicyRole[];
  permissive: boolean;
  using: TemplateExpression;
  withCheck: TemplateExpression;
  /** Which column the template compares against, if any. */
  column?: 'owner' | 'email';
}

export const RLS_POLICY_TEMPLATES: RlsPolicyTemplate[] = [
  {
    id: 'public_read',
    command: 'SELECT',
    roles: ['anon', 'authenticated'],
    permissive: true,
    using: 'true',
    withCheck: null,
  },
  {
    id: 'authenticated_read',
    command: 'SELECT',
    roles: ['authenticated'],
    permissive: true,
    using: 'true',
    withCheck: null,
  },
  {
    id: 'own_select',
    command: 'SELECT',
    roles: ['authenticated'],
    permissive: true,
    using: 'owner',
    withCheck: null,
    column: 'owner',
  },
  {
    id: 'own_insert',
    command: 'INSERT',
    roles: ['authenticated'],
    permissive: true,
    using: null,
    withCheck: 'owner',
    column: 'owner',
  },
  {
    id: 'own_update',
    command: 'UPDATE',
    roles: ['authenticated'],
    permissive: true,
    using: 'owner',
    withCheck: 'owner',
    column: 'owner',
  },
  {
    id: 'own_delete',
    command: 'DELETE',
    roles: ['authenticated'],
    permissive: true,
    using: 'owner',
    withCheck: null,
    column: 'owner',
  },
  {
    id: 'own_all',
    command: 'ALL',
    roles: ['authenticated'],
    permissive: true,
    using: 'owner',
    withCheck: 'owner',
    column: 'owner',
  },
  {
    id: 'email_match',
    command: 'SELECT',
    roles: ['authenticated'],
    permissive: true,
    using: 'email',
    withCheck: null,
    column: 'email',
  },
];

export interface TemplateContext {
  helpers: RlsHelpers;
  column?: Pick<ColumnInfo, 'name' | 'type'>;
}

function resolveExpression(kind: TemplateExpression, ctx: TemplateContext): string {
  switch (kind) {
    case 'true':
      return 'true';
    case 'owner':
      return ownerExpression(ctx.helpers, ctx.column ?? { name: 'user_id', type: 'uuid' });
    case 'email':
      return emailExpression(ctx.helpers, ctx.column ?? { name: 'email' });
    default:
      return '';
  }
}

export interface TemplateFill {
  command: RlsPolicyCommand;
  roles: RlsPolicyRole[];
  permissive: boolean;
  using: string;
  withCheck: string;
}

/** The form values a template produces for the given database and column. */
export function applyTemplate(template: RlsPolicyTemplate, ctx: TemplateContext): TemplateFill {
  return {
    command: template.command,
    roles: [...template.roles],
    permissive: template.permissive,
    using: resolveExpression(template.using, ctx),
    withCheck: resolveExpression(template.withCheck, ctx),
  };
}

const idLikeType = (type: string) => /^(uuid|text|character varying|varchar)/i.test(type);

/**
 * The column most likely to hold the signed-in user's id: a well-known name,
 * then any user/owner-looking uuid or text column, then the first uuid column
 * that is not the table's own id. Never the first column by position, and
 * never an integer: undefined means "let the user choose".
 */
export function pickOwnerColumn(columns: ColumnInfo[]): ColumnInfo | undefined {
  const named = pickColumn(columns, OWNER_COLUMN_CANDIDATES);
  if (named) return named;
  const looksLikeUser = columns.find(
    (c) => /(user|owner|author|creator)/i.test(c.name) && idLikeType(c.type),
  );
  if (looksLikeUser) return looksLikeUser;
  return columns.find((c) => /^uuid$/i.test(c.type) && c.name.toLowerCase() !== 'id');
}

/** A warning for an owner column that cannot hold a user id (auth.uid() is a uuid/text value). */
export function ownerColumnWarning(column: Pick<ColumnInfo, 'name' | 'type'> | undefined, text: Texts): string | null {
  if (!column) return null;
  if (idLikeType(column.type)) return null;
  return text('ownerColumnType', { column: column.name, type: column.type });
}
