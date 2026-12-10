/**
 * Who may read pg_stat_statements inside a project database (#408).
 *
 * The extension grants SELECT on its views to PUBLIC, and the RLS bootstrap grants SELECT on
 * every relation in `public` to `anon`, so the data API served the views. The statistics are
 * cluster-wide and `anon` / `authenticated` / `service_role` are one set of roles for the whole
 * server, so a request in one project could read the normalized SQL other projects ran under the
 * same role.
 *
 * The statement closes the views and functions to those roles and keeps them readable by the
 * project's own role (the Slow queries advisor reads as that role). Project databases are owned
 * by the platform admin, so the project role is found as the role holding CREATE on the database.
 *
 * Idempotent, and a no-op where the extension is not installed. Needs the admin connection.
 */
export const LOCK_STATEMENT_STATS_SQL = `
DO $bf_stats$
DECLARE
  ext oid;
  obj record;
  grantee record;
BEGIN
  SELECT oid INTO ext FROM pg_extension WHERE extname = 'pg_stat_statements';
  IF ext IS NULL THEN
    RETURN;
  END IF;

  FOR obj IN
    SELECT c.oid::regclass::text AS name, 'TABLE' AS kind, 'SELECT' AS privilege
      FROM pg_depend d JOIN pg_class c ON c.oid = d.objid
     WHERE d.classid = 'pg_class'::regclass AND d.refclassid = 'pg_extension'::regclass
       AND d.refobjid = ext AND d.deptype = 'e'
    UNION ALL
    SELECT p.oid::regprocedure::text, 'FUNCTION', 'EXECUTE'
      FROM pg_depend d JOIN pg_proc p ON p.oid = d.objid
     WHERE d.classid = 'pg_proc'::regclass AND d.refclassid = 'pg_extension'::regclass
       AND d.refobjid = ext AND d.deptype = 'e'
  LOOP
    EXECUTE format('REVOKE ALL ON %s %s FROM PUBLIC', obj.kind, obj.name);

    FOR grantee IN
      SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role')
    LOOP
      EXECUTE format('REVOKE ALL ON %s %s FROM %I', obj.kind, obj.name, grantee.rolname);
    END LOOP;

    -- The reset function stays closed: the extension never granted it to PUBLIC.
    CONTINUE WHEN obj.name LIKE '%pg_stat_statements_reset(%';

    FOR grantee IN
      SELECT DISTINCT r.rolname
        FROM pg_database db
        CROSS JOIN LATERAL aclexplode(db.datacl) a
        JOIN pg_roles r ON r.oid = a.grantee
       WHERE db.datname = current_database() AND a.privilege_type = 'CREATE'
         AND r.rolname NOT IN ('anon', 'authenticated', 'service_role')
    LOOP
      EXECUTE format('GRANT %s ON %s %s TO %I', obj.privilege, obj.kind, obj.name, grantee.rolname);
    END LOOP;
  END LOOP;
END
$bf_stats$;`;
