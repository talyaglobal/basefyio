-- Functions, Stage 2 and 3. Additive only: one nullable column, new columns with defaults, new tables.

-- Bytes of a built bundle, counted in the project's artefact quota.
ALTER TABLE "edge_function_versions" ADD COLUMN "bundle_size" INTEGER;

-- Metering (Stage 3): absolute values copied from the durable Redis counters by a leader-only pass.
ALTER TABLE "project_usage" ADD COLUMN "function_invocations_month" BIGINT NOT NULL DEFAULT 0;
ALTER TABLE "project_usage" ADD COLUMN "function_compute_ms_month" BIGINT NOT NULL DEFAULT 0;
ALTER TABLE "team_usage" ADD COLUMN "function_invocations_month" BIGINT NOT NULL DEFAULT 0;
ALTER TABLE "team_usage" ADD COLUMN "function_compute_ms_month" BIGINT NOT NULL DEFAULT 0;

-- Invocations and logs (Stage 3): outside schema.prisma (kept by scripts/migrate.mjs), partitioned by day.
-- The partitions are UNLOGGED so that call volume never reaches the WAL archive; they are lost on crash
-- recovery, an accepted consequence (plan 3.5). Billing counters do not live here. Daily partitions are
-- created ahead and dropped after their retention by a leader-only job; the DEFAULT partitions catch any
-- row outside the created ranges so that an insert never fails.
CREATE TABLE IF NOT EXISTS "function_invocations" (
  "id"           UUID        NOT NULL,
  "project_id"   TEXT        NOT NULL,
  "function_id"  TEXT        NOT NULL,
  "slug"         TEXT        NOT NULL,
  "version_id"   TEXT,
  "status"       TEXT        NOT NULL,
  "http_status"  INTEGER,
  "duration_ms"  INTEGER     NOT NULL,
  "cpu_ms"       INTEGER,
  "trigger"      TEXT        NOT NULL DEFAULT 'http',
  "error"        TEXT,
  "started_at"   TIMESTAMPTZ NOT NULL
) PARTITION BY RANGE ("started_at");
CREATE INDEX IF NOT EXISTS "function_invocations_project_slug_started_idx" ON "function_invocations" ("project_id", "slug", "started_at" DESC);
CREATE INDEX IF NOT EXISTS "function_invocations_id_idx" ON "function_invocations" ("id");
CREATE UNLOGGED TABLE IF NOT EXISTS "function_invocations_default" PARTITION OF "function_invocations" DEFAULT;

CREATE TABLE IF NOT EXISTS "function_logs" (
  "id"             BIGSERIAL,
  "project_id"     TEXT        NOT NULL,
  "slug"           TEXT        NOT NULL,
  "invocation_id"  TEXT,
  "ts"             TIMESTAMPTZ NOT NULL,
  "level"          TEXT        NOT NULL,
  "message"        TEXT        NOT NULL
) PARTITION BY RANGE ("ts");
CREATE INDEX IF NOT EXISTS "function_logs_project_slug_ts_idx" ON "function_logs" ("project_id", "slug", "ts");
CREATE INDEX IF NOT EXISTS "function_logs_invocation_idx" ON "function_logs" ("invocation_id");
CREATE UNLOGGED TABLE IF NOT EXISTS "function_logs_default" PARTITION OF "function_logs" DEFAULT;
