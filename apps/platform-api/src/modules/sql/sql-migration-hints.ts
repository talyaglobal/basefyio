/**
 * What to do instead, for the statements and errors a migration written for
 * another Postgres host runs into in the SQL editor (#295).
 *
 * Pure functions. They only add words to a refusal or an error; they never
 * change what the guard refuses or what Postgres accepts.
 */
import { Statement, splitStatements } from './sql-lexer';
import { quoteIdent } from '../advisors/advisor-rules';

/** A next step for a statement the guard refuses for every caller, or null. */
export function forbiddenOperationHint(pattern: string): string | null {
  switch (pattern) {
    case 'CREATE EXTENSION':
      return 'Turn extensions on from Database → Extensions (or PUT /api/projects/:projectId/database/extensions), then remove the CREATE EXTENSION line from the script.';
    case 'GRANT':
    case 'REVOKE':
    case 'ALTER DEFAULT PRIVILEGES':
      return 'New tables are granted to anon and authenticated by Settings → Data access ("Grant API access to new tables automatically"); service_role always gets them. To run your own GRANT, REVOKE or ALTER DEFAULT PRIVILEGES, apply the migration over the direct database connection (the Connection panel of the project), where it runs as the project owner and Postgres permissions apply.';
    case 'SET ROLE':
      return 'Use SET LOCAL ROLE service_role; as the first statement of the same run instead. It lasts until the run ends and bypasses row-level security, so it can seed tables with FORCE ROW LEVEL SECURITY.';
    case 'COPY':
      return 'Load CSV or JSON rows with the Table Editor import, or run COPY from psql (\\copy) over the direct database connection.';
    default:
      return null;
  }
}

/** One `CREATE EXTENSION IF NOT EXISTS name …;` statement of a script. */
export interface ExtensionIfNotExists {
  /** Extension name as Postgres stores it (unquoted names fold to lower case). */
  name: string;
  /** Offsets of the statement in the script, its trailing `;` included. */
  start: number;
  end: number;
}

/**
 * The `CREATE EXTENSION IF NOT EXISTS name [WITH] [SCHEMA s] [VERSION v] [CASCADE]`
 * statements of a script (#295). A migration written for another host carries
 * one for an extension the project already has; the SQL editor skips exactly
 * those and still refuses every other CREATE EXTENSION (the guard is unchanged).
 * Statements of any other shape are not returned, so they reach the guard.
 */
export function createExtensionIfNotExistsStatements(sql: string): ExtensionIfNotExists[] {
  let statements: Statement[];
  try {
    statements = splitStatements(sql);
  } catch {
    return [];
  }
  const out: ExtensionIfNotExists[] = [];
  for (const st of statements) {
    const t = st.tokens;
    const w = (i: number, v: string) => t[i]?.type === 'word' && t[i].upper === v;
    if (!(w(0, 'CREATE') && w(1, 'EXTENSION') && w(2, 'IF') && w(3, 'NOT') && w(4, 'EXISTS'))) continue;
    const nameTok = t[5];
    if (!nameTok || (nameTok.type !== 'word' && nameTok.type !== 'qident')) continue;
    // Only the documented options may follow; anything else goes to the guard as written.
    let i = 6;
    let ok = true;
    if (w(i, 'WITH')) i++;
    while (i < t.length) {
      if (w(i, 'CASCADE')) {
        i++;
      } else if ((w(i, 'SCHEMA') || w(i, 'VERSION')) && t[i + 1] && ['word', 'qident', 'string'].includes(t[i + 1].type)) {
        i += 2;
      } else {
        ok = false;
        break;
      }
    }
    if (!ok) continue;
    let end = st.end;
    const semi = /^\s*;/.exec(sql.slice(end));
    if (semi) end += semi[0].length;
    out.push({ name: nameTok.type === 'word' ? nameTok.value.toLowerCase() : nameTok.value, start: st.start, end });
  }
  return out;
}

/**
 * The script with the given statements blanked out. Every character becomes a
 * space and every line break stays, so error positions and line numbers that
 * Postgres reports for the rest of the script still point at the right place.
 */
export function blankStatements(sql: string, ranges: { start: number; end: number }[]): string {
  let out = sql;
  for (const r of ranges) {
    const blank = sql.slice(r.start, r.end).replace(/[^\n]/g, ' ');
    out = out.slice(0, r.start) + blank + out.slice(r.end);
  }
  return out;
}

/** The notice for a skipped CREATE EXTENSION IF NOT EXISTS of an extension that is already on. */
export function extensionAlreadyEnabledNotice(name: string): { severity: string; message: string; hint: string } {
  return {
    severity: 'NOTICE',
    message: `Extension "${name}" is already enabled in this project; the CREATE EXTENSION IF NOT EXISTS statement was skipped.`,
    hint: 'Extensions are turned on and off from Database → Extensions.',
  };
}

/** The refusal for CREATE EXTENSION IF NOT EXISTS of an extension that is not on yet. */
export function extensionNotEnabledMessage(name: string): string {
  return `Forbidden SQL operation: CREATE EXTENSION. Extension "${name}" is not enabled in this project. Turn it on from Database → Extensions (or PUT /api/projects/:projectId/database/extensions), then run the script again: a CREATE EXTENSION IF NOT EXISTS line for an enabled extension is skipped.`;
}

/**
 * A next step for a Postgres error that a migration written for a host whose
 * auth.uid() returns uuid, or which keeps users in an auth.users table, hits
 * here. Null when the error is anything else.
 */
export function migrationErrorHint(err: { code?: string; message?: string }): string | null {
  const message = String(err?.message ?? '');
  // operator does not exist: uuid = text (or text = uuid)
  if (err?.code === '42883' && /\buuid\s*=\s*text\b|\btext\s*=\s*uuid\b/i.test(message)) {
    return 'A uuid is compared with text. If one side is auth.uid(): it returns uuid in projects created since December 2026 and text in older ones (select pg_typeof(auth.uid()) tells). With a text helper, switch it to uuid under Database → Policies ("Switch to uuid") while nothing uses it yet; either way a cast works: user_id = auth.uid()::uuid, owner_id = auth.uid()::text.';
  }
  // column "x" is of type uuid but default expression is of type text
  if (err?.code === '42804' && /type uuid but default expression is of type text/i.test(message)) {
    return 'The default is text but the column is uuid. If it is auth.uid(), this project\'s helper returns text (projects created before December 2026): switch it to uuid under Database → Policies ("Switch to uuid"), or write DEFAULT (auth.uid())::uuid.';
  }
  // relation "auth.users" does not exist / referenced relation "users" is not a table
  if (err?.code === '42P01' && /"auth\.users"/i.test(message)) {
    return "This project's users live in its auth service, so there is no auth.users table until you turn one on: Authentication → Settings → \"auth.users table\" (or PUT /api/projects/:projectId/auth/users-table with {\"enabled\": true}) keeps a read-only copy of the users there (foreign keys and sign-up triggers work against it). Otherwise drop the REFERENCES auth.users(id) clause and keep the column as uuid NOT NULL DEFAULT auth.uid().";
  }
  return null;
}

/**
 * Views a script creates without `security_invoker` (#296). Such a view reads its tables with
 * its owner's rights, so row-level security on them does not apply to the view's readers. The
 * SQL editor answers each with a warning notice; the statement itself runs unchanged.
 * Temporary and materialized views are left out (neither is reachable through the data API in
 * a way security_invoker changes). Returns display names (`schema.view` or `view`).
 */
export function viewsWithoutSecurityInvoker(sql: string): string[] {
  let statements: Statement[];
  try {
    statements = splitStatements(sql);
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const st of statements) {
    const t = st.tokens;
    let i = 0;
    if (t[i]?.upper !== 'CREATE') continue;
    i++;
    if (t[i]?.upper === 'OR' && t[i + 1]?.upper === 'REPLACE') i += 2;
    if (t[i]?.upper === 'TEMP' || t[i]?.upper === 'TEMPORARY') continue;
    if (t[i]?.upper === 'RECURSIVE') i++;
    if (t[i]?.upper !== 'VIEW') continue;
    i++;
    const name: string[] = [];
    while (t[i] && (t[i].type === 'word' || t[i].type === 'qident')) {
      if (t[i].type === 'word' && (t[i].upper === 'AS' || t[i].upper === 'WITH')) break;
      name.push(t[i].value);
      i++;
      if (t[i]?.type === 'punct' && t[i].value === '.') i++;
      else break;
    }
    if (!name.length) continue;
    // Options sit before AS: CREATE VIEW v WITH (security_invoker = true) AS …
    let invoker = false;
    for (let j = i; j < t.length && !(t[j].type === 'word' && t[j].upper === 'AS'); j++) {
      if (t[j].type === 'word' && t[j].upper === 'SECURITY_INVOKER') {
        const v = t[j + 2]?.upper ?? '';
        invoker = !(t[j + 1]?.value === '=' && ['FALSE', 'OFF', '0', 'NO'].includes(v.replace(/'/g, '')));
      }
    }
    if (!invoker) out.push(name.map(quoteIdent).join('.'));
  }
  return out;
}

/** The notice the SQL editor adds for one such view. */
export function viewSecurityNotice(view: string): { severity: string; message: string; hint: string } {
  return {
    severity: 'WARNING',
    message: `View ${view} runs with its owner's rights: row-level security on the tables it reads does not apply to its readers, and anon or authenticated may be able to read every row through the data API.`,
    hint: `Run ALTER VIEW ${view} SET (security_invoker = true); or create it as CREATE VIEW ${view} WITH (security_invoker = true) AS …`,
  };
}
