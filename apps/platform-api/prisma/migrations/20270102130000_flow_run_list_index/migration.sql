-- The run list of a flow reads its newest runs. With flow_id alone every run of the flow is read and sorted.
--
-- Built only on a small table, where it takes well under a second (as for the audit_logs severity index): a plain
-- CREATE INDEX blocks writes. On a larger table nothing happens; the list keeps working, only slower.
DO $$
BEGIN
  IF pg_relation_size('"flow_run"') < 128 * 1024 * 1024 THEN
    CREATE INDEX IF NOT EXISTS "flow_run_flow_id_created_at_id_idx" ON "flow_run"("flow_id", "created_at" DESC, "id" DESC);
  ELSE
    RAISE NOTICE 'flow_run is large: build flow_run_flow_id_created_at_id_idx with CREATE INDEX CONCURRENTLY';
  END IF;
END $$;
