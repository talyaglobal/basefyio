/**
 * Functions that run their text argument as SQL (ts_stat, ts_rewrite, the *_to_xml
 * family). Called from a browser-shippable role they re-enter the executor and were
 * the carrier of two role-escalation reports (N1, N2), so a project database does not
 * leave them callable by PUBLIC, anon or authenticated.
 *
 * Needs a superuser connection (pg_catalog functions are owned by it); on a connection
 * that is not one the REVOKE is a no-op with a warning, never an error. Idempotent.
 * Same statement as .claude/notes/layer2-revoke.sql, which is how existing databases
 * are brought in line.
 */
export const SQL_EXEC_FUNCTIONS = [
  'ts_stat', 'ts_rewrite',
  'query_to_xml', 'query_to_xml_and_xmlschema', 'query_to_xmlschema',
  'cursor_to_xml', 'cursor_to_xmlschema',
  'table_to_xml', 'table_to_xml_and_xmlschema', 'table_to_xmlschema',
  'schema_to_xml', 'schema_to_xml_and_xmlschema', 'schema_to_xmlschema',
  'database_to_xml', 'database_to_xml_and_xmlschema', 'database_to_xmlschema',
] as const;

export function restrictSqlExecFunctionsSql(ownerRole: string): string {
  const owner = ownerRole.replace(/[^a-z0-9_]/g, '');
  const names = SQL_EXEC_FUNCTIONS.map((n) => `'${n}'`).join(',');
  return `DO $bf$
DECLARE f record;
BEGIN
  FOR f IN
    SELECT p.oid::regprocedure AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'pg_catalog' AND p.proname IN (${names})
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f.sig);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname IN ('anon','authenticated')) THEN
      EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM anon, authenticated', f.sig);
    END IF;
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO "${owner}"', f.sig);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f.sig);
    END IF;
  END LOOP;
END $bf$`;
}
