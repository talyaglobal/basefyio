import { ForbiddenException } from '@nestjs/common';
import { tokenize } from './sql-lexer';

/**
 * SECURITY DEFINER functions on the SQL route for the anon key (#534).
 *
 * A definer function runs as its owner, and the owner is not subject to row-level policy. The REST
 * rpc route therefore refuses such a function for an anonymous caller unless the owner opened it
 * to anon on purpose (REVOKE EXECUTE … FROM PUBLIC, GRANT EXECUTE … TO anon; see
 * PublicApiService.rpc). `/sql/execute` with the same anon key ran `select public.fn()` without
 * that check, so a function the REST route refused still read the table its policies close.
 *
 * The SQL route cannot pick "the" function a statement calls the way rpc can, so it refuses a
 * statement that names any such function at all: every identifier of the statement (and of the
 * text inside its string literals, which a user function could run) is compared with the names of
 * the definer functions the anon role may execute and the owner did not open to it. Names are
 * compared case-insensitively and cut to Postgres' 63-byte identifier length, so a quoted, escaped
 * or over-long spelling of the name is the same name. A false match (a column called like such a
 * function) is refused too; that only ever narrows what the public anon key can do.
 *
 * Not covered, on the REST route either: a definer function reached through a view, a trigger,
 * an operator, a cast or a policy expression; and a name assembled at run time and handed to a
 * user function that executes text. The SQL guard already refuses the built-ins that execute text
 * (query_to_xml, ts_stat, …) for public keys.
 */

/** `ANON_SQL_DEFINER_CHECK=log` admits such a statement and only logs it (opt-out; default refuses). */
export const ANON_SQL_DEFINER_CHECK_ENV = 'ANON_SQL_DEFINER_CHECK';

export function anonSqlDefinerCheckMode(value: unknown): 'enforce' | 'log' {
  return String(value ?? '').trim().toLowerCase() === 'log' ? 'log' : 'enforce';
}

/** Postgres truncates identifiers to NAMEDATALEN - 1 bytes. */
const MAX_IDENTIFIER_BYTES = 63;
const MAX_LITERAL_DEPTH = 3;
const MAX_NAMES = 5_000;

function truncateIdentifier(name: string): string {
  const bytes = Buffer.from(name, 'utf8');
  if (bytes.length <= MAX_IDENTIFIER_BYTES) return name;
  // Never split a multi-byte character, as Postgres' pg_mbcliplen does not.
  let end = MAX_IDENTIFIER_BYTES;
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end--;
  return bytes.subarray(0, end).toString('utf8');
}

/**
 * Every name a statement could use to call a function: unquoted words and quoted identifiers,
 * lower-cased and cut to 63 bytes, from the statement and from the contents of its string
 * literals (read as SQL of their own, a few levels deep).
 */
export function referencedNames(query: string): string[] {
  const names = new Set<string>();
  const visit = (sql: string, depth: number) => {
    for (const t of tokenize(sql)) {
      if (t.type === 'word' || t.type === 'qident') {
        const cut = truncateIdentifier(t.value);
        // Both foldings: JS lower-cases Unicode, SQL lower() under collation "C" only ASCII.
        for (const name of [cut.toLowerCase(), cut.replace(/[A-Z]/g, (c) => c.toLowerCase())]) {
          if (name) names.add(name);
        }
        // Fail closed: a partial list would let a padded statement hide a function name.
        if (names.size > MAX_NAMES) {
          throw new ForbiddenException(
            'This statement is too large to check for SECURITY DEFINER functions with the anon key. ' +
              'Send a shorter statement, or use a signed-in user token or the service key.',
          );
        }
      } else if (t.type === 'string' && t.quote !== 'bit' && depth < MAX_LITERAL_DEPTH && t.value.trim()) {
        visit(t.value, depth + 1);
      }
    }
  };
  visit(query, 0);
  return [...names];
}

/**
 * The definer functions among `$1` (lower-cased names) that the current role (anon, after SET LOCAL
 * ROLE) may execute and that the owner did not open to anon. "Opened" is the rpc route's rule:
 * EXECUTE granted to anon and not to PUBLIC. Trigger and event-trigger functions cannot be called
 * from a statement. Every name is schema-qualified so the statement's search_path cannot shadow
 * the catalog functions this reads with.
 */
export const ANON_DEFINER_FUNCTIONS_SQL = `
SELECT n.nspname AS schema, p.proname AS name
  FROM pg_catalog.pg_proc p
  JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
 WHERE p.prosecdef
   AND pg_catalog.lower(p.proname::text) = ANY ($1::text[])
   AND n.nspname <> ALL (ARRAY['pg_catalog', 'information_schema'])
   AND p.prorettype <> ALL (ARRAY['pg_catalog.trigger'::pg_catalog.regtype, 'pg_catalog.event_trigger'::pg_catalog.regtype]::pg_catalog.oid[])
   AND pg_catalog.has_function_privilege(p.oid, 'EXECUTE')
   AND NOT (
         p.proacl IS NOT NULL
     AND EXISTS (SELECT 1 FROM pg_catalog.aclexplode(p.proacl) a
                   JOIN pg_catalog.pg_roles r ON r.oid = a.grantee
                  WHERE r.rolname = 'anon' AND a.privilege_type = 'EXECUTE')
     AND NOT EXISTS (SELECT 1 FROM pg_catalog.aclexplode(p.proacl) a
                      WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE')
   )
 ORDER BY 1, 2
 LIMIT 5`;

/** The refusal, worded like the rpc route's (same advice, same three ways out). */
export function anonDefinerRefusal(found: Array<{ schema: string; name: string }>): string {
  const first = found[0];
  const fn = `${first.schema}.${first.name}`;
  const list = found.map((f) => `${f.schema}.${f.name}`).join(', ');
  return (
    `This statement names SECURITY DEFINER function ${found.length > 1 ? `s ${list}` : fn}: ` +
    `a definer function runs as its owner, so row-level policies do not apply inside it. ` +
    `The anon key may call it only after you restrict EXECUTE and grant it to anon: ` +
    `REVOKE EXECUTE ON FUNCTION ${fn} FROM PUBLIC; GRANT EXECUTE ON FUNCTION ${fn} TO anon; ` +
    `(run both over the direct database connection). ` +
    `Otherwise call it with a signed-in user's access token, or from your server with the service key.`
  );
}
