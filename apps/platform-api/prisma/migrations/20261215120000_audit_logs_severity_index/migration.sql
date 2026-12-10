-- #382: index for the audit-log severity filter, newest first.
--
-- On a large audit_logs table this migration does nothing: a plain CREATE INDEX would block
-- every write for minutes, and migrations run before the API starts. There the index is built
-- with CREATE INDEX CONCURRENTLY after start-up by AuditLogIndexesService (same name).
-- On a small table (fresh install, development, the shadow database) it is built here, which
-- takes well under a second, so the migration history and schema.prisma stay in step.
DO $$
BEGIN
  IF to_regclass('"audit_logs_severity_created_at_idx"') IS NULL
     AND pg_relation_size('"audit_logs"') < 128 * 1024 * 1024 THEN
    CREATE INDEX "audit_logs_severity_created_at_idx" ON "audit_logs"("severity", "created_at" DESC);
  END IF;
END $$;
