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
    return "This project's users live in its auth service, not in an auth.users table. Drop the REFERENCES auth.users(id) clause and keep the column as uuid NOT NULL DEFAULT auth.uid(); see the import checklist in the security docs.";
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
