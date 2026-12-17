/**
 * SQL of the database-event outbox inside a project's own database (Stage 16, outbox design 5.5 of the 2026-11-20
 * note). Everything here runs as the project's own database role (the owner of its tables) through
 * ProjectRlsRunner.runAsOwner.
 *
 * Expand-only and idempotent: `ensure` creates schema `bf_hooks` (table `outbox`, table `paused`, one trigger
 * function) only when the first database trigger is installed, and may run any number of times. Tables without a
 * platform trigger are never touched. `uninstall` removes the schema only when no trigger uses the function any more.
 *
 * The trigger function:
 *  - SECURITY DEFINER with a fixed `search_path = pg_catalog, pg_temp` and fully qualified names, so a writer that
 *    is anon / authenticated / service_role needs no right on `bf_hooks`, and no object the writer controls is ever
 *    resolved by name inside it. EXECUTE is revoked from PUBLIC, so only the owner can attach it to a table.
 *  - writes one tiny row: trigger id, operation, schema, table and the primary-key values (never the row itself).
 *  - takes no lock beyond its own insert, has no exception block (no subtransaction per row) and does nothing while
 *    its trigger is paused, so it never blocks or fails the writing transaction for longer than one indexed insert.
 */
import { dbTriggerName } from './function-triggers.constants';

export function quoteIdent(name: string): string {
  return `"${String(name).replace(/"/g, '""')}"`;
}

export function quoteLiteral(value: string): string {
  if (/\0/.test(value)) throw new Error('NUL in a literal');
  return `'${String(value).replace(/'/g, "''")}'`;
}

/** One advisory lock serialises installs inside one database (CREATE OR REPLACE FUNCTION is not concurrency-safe). */
export const INSTALL_LOCK_SQL = `SELECT pg_advisory_xact_lock(hashtext('basefyio.bf_hooks.install'))`;

export const ENSURE_OUTBOX_SQL = [
  `CREATE SCHEMA IF NOT EXISTS bf_hooks`,
  `COMMENT ON SCHEMA bf_hooks IS 'basefyio function triggers: managed by the platform, do not change'`,
  `REVOKE ALL ON SCHEMA bf_hooks FROM PUBLIC`,
  `CREATE TABLE IF NOT EXISTS bf_hooks.outbox (
     id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
     trigger_id text NOT NULL,
     op text NOT NULL,
     schema_name text NOT NULL,
     table_name text NOT NULL,
     row_key jsonb,
     created_at timestamptz NOT NULL DEFAULT clock_timestamp()
   )`,
  `CREATE INDEX IF NOT EXISTS outbox_created_at_idx ON bf_hooks.outbox (created_at, id)`,
  `CREATE TABLE IF NOT EXISTS bf_hooks.paused (trigger_id text PRIMARY KEY, since timestamptz NOT NULL DEFAULT now())`,
  `REVOKE ALL ON bf_hooks.outbox, bf_hooks.paused FROM PUBLIC`,
  `CREATE OR REPLACE FUNCTION bf_hooks.capture() RETURNS trigger
   LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $bf$
   DECLARE
     r jsonb;
     k jsonb := '{}'::jsonb;
     i integer;
   BEGIN
     IF EXISTS (SELECT 1 FROM bf_hooks.paused p WHERE p.trigger_id = TG_ARGV[0]) THEN
       RETURN NULL;
     END IF;
     IF TG_OP = 'DELETE' THEN r := pg_catalog.to_jsonb(OLD); ELSE r := pg_catalog.to_jsonb(NEW); END IF;
     FOR i IN 1 .. TG_NARGS - 1 LOOP
       k := k || pg_catalog.jsonb_build_object(TG_ARGV[i], r -> TG_ARGV[i]);
     END LOOP;
     INSERT INTO bf_hooks.outbox (trigger_id, op, schema_name, table_name, row_key)
     VALUES (TG_ARGV[0], pg_catalog.lower(TG_OP), TG_TABLE_SCHEMA, TG_TABLE_NAME, k);
     RETURN NULL;
   END
   $bf$`,
  `REVOKE ALL ON FUNCTION bf_hooks.capture() FROM PUBLIC`,
  // Roles the data API switches to get nothing here, also when a global default privilege would have granted it.
  `DO $bf$
   DECLARE r text;
   BEGIN
     FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
       IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = r) THEN
         EXECUTE pg_catalog.format('REVOKE ALL ON SCHEMA bf_hooks FROM %I', r);
         EXECUTE pg_catalog.format('REVOKE ALL ON ALL TABLES IN SCHEMA bf_hooks FROM %I', r);
         EXECUTE pg_catalog.format('REVOKE ALL ON FUNCTION bf_hooks.capture() FROM %I', r);
       END IF;
     END LOOP;
   END
   $bf$`,
];

/** Kind and primary-key columns (in key order) of one table; no row when it does not exist. */
export const TABLE_INFO_SQL = `
  SELECT c.relkind::text AS kind,
         COALESCE((SELECT array_agg(a.attname::text ORDER BY array_position(i.indkey::int2[], a.attnum))
                     FROM pg_catalog.pg_index i
                     JOIN pg_catalog.pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey::int2[])
                    WHERE i.indrelid = c.oid AND i.indisprimary), ARRAY[]::text[]) AS pk
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = $1 AND c.relname = $2`;

export function attachTriggerSql(a: { triggerId: string; schema: string; table: string; events: readonly string[]; keyColumns: readonly string[] }): string[] {
  const ops = a.events.map((e) => e.toUpperCase()).filter((e) => e === 'INSERT' || e === 'UPDATE' || e === 'DELETE');
  if (!ops.length) throw new Error('no database operation');
  const name = quoteIdent(dbTriggerName(a.triggerId));
  const table = `${quoteIdent(a.schema)}.${quoteIdent(a.table)}`;
  const args = [a.triggerId, ...a.keyColumns].map(quoteLiteral).join(', ');
  return [
    `DROP TRIGGER IF EXISTS ${name} ON ${table}`,
    `CREATE TRIGGER ${name} AFTER ${ops.join(' OR ')} ON ${table} FOR EACH ROW EXECUTE FUNCTION bf_hooks.capture(${args})`,
  ];
}

export function detachTriggerSql(a: { triggerId: string; schema: string; table: string }): string {
  return `DROP TRIGGER IF EXISTS ${quoteIdent(dbTriggerName(a.triggerId))} ON ${quoteIdent(a.schema)}.${quoteIdent(a.table)}`;
}

/** Whether the outbox exists in this database. */
export const OUTBOX_EXISTS_SQL = `SELECT to_regclass('bf_hooks.outbox') IS NOT NULL AS ok`;

export const FORGET_TRIGGER_SQL = [`DELETE FROM bf_hooks.outbox WHERE trigger_id = $1`, `DELETE FROM bf_hooks.paused WHERE trigger_id = $1`];

/**
 * Removes the outbox once no trigger uses the function. RESTRICT throughout: anything a customer added to the schema
 * keeps it (and the function) in place.
 */
export const UNINSTALL_IF_UNUSED_SQL = `DO $bf$
BEGIN
  IF to_regprocedure('bf_hooks.capture()') IS NULL THEN RETURN; END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t WHERE t.tgfoid = 'bf_hooks.capture()'::regprocedure) THEN RETURN; END IF;
  BEGIN
    DROP FUNCTION bf_hooks.capture();
    DROP TABLE IF EXISTS bf_hooks.outbox;
    DROP TABLE IF EXISTS bf_hooks.paused;
    DROP SCHEMA bf_hooks;
  EXCEPTION WHEN dependent_objects_still_exist THEN
    RAISE NOTICE 'bf_hooks kept: it holds other objects';
  END;
END
$bf$`;

/** Bytes of a row key (as JSON text) the pump copies; a larger key is dropped with its row, never read into the API. */
export const OUTBOX_ROW_KEY_MAX_BYTES = 8192;

/**
 * Claims and removes one batch: oldest rows first, skipping rows another poll holds (two API replicas never move one
 * row twice). Runs inside the pump's transaction, so a failed copy rolls the delete back.
 *
 * `bf_hooks.outbox` belongs to the project's own role, so anything in it may have been written by hand. Every column
 * is bounded here, inside the project database, before it reaches the API: identifiers are cut to their longest
 * valid length, a row key larger than OUTBOX_ROW_KEY_MAX_BYTES comes back as NULL with `oversize`, and a time that is
 * not finite as NULL. Rows are found by ctid (never by a cast of `id`), so no value of one row can fail the statement
 * for the batch. $1 = batch size, $2 = OUTBOX_ROW_KEY_MAX_BYTES.
 */
export const CLAIM_OUTBOX_SQL = `
  WITH picked AS (
    SELECT ctid FROM bf_hooks.outbox
     ORDER BY created_at, id
     LIMIT $1
     FOR UPDATE SKIP LOCKED
  )
  DELETE FROM bf_hooks.outbox o
   WHERE o.ctid = ANY (ARRAY(SELECT ctid FROM picked))
  RETURNING left(o.id::text, 36) AS id,
            left(o.trigger_id::text, 64) AS trigger_id,
            left(o.op::text, 8) AS op,
            left(o.schema_name::text, 64) AS schema_name,
            left(o.table_name::text, 64) AS table_name,
            CASE WHEN octet_length(o.row_key::text) <= $2 THEN o.row_key END AS row_key,
            COALESCE(octet_length(o.row_key::text) > $2, false) AS oversize,
            CASE WHEN isfinite(o.created_at)
                 THEN to_char(o.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END AS created_at`;

/** Rows waiting, counted up to a cap (never a full scan of a large backlog). */
export const COUNT_OUTBOX_SQL = `SELECT count(*)::int AS n FROM (SELECT 1 FROM bf_hooks.outbox LIMIT $1) AS s`;

export const PAUSE_SQL = `INSERT INTO bf_hooks.paused (trigger_id) SELECT unnest($1::text[]) ON CONFLICT DO NOTHING`;
export const RESUME_SQL = `DELETE FROM bf_hooks.paused WHERE trigger_id = ANY ($1::text[])`;
