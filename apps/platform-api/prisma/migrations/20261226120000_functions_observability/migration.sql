-- Functions, Stages 16 (cron parts) and 18. Additive only: new columns with defaults, one nullable column, one new table.

-- Schedules: time zone, retry policy and the last error (Stage 16).
ALTER TABLE "edge_function_schedules" ADD COLUMN "timezone" TEXT NOT NULL DEFAULT 'UTC';
ALTER TABLE "edge_function_schedules" ADD COLUMN "max_retries" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "edge_function_schedules" ADD COLUMN "attempt" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "edge_function_schedules" ADD COLUMN "retry_at" TIMESTAMP(3);
ALTER TABLE "edge_function_schedules" ADD COLUMN "last_error" TEXT;
CREATE INDEX "edge_function_schedules_enabled_retry_at_idx" ON "edge_function_schedules"("enabled", "retry_at");

-- Cold starts per call (Stage 18). Nullable: rows written before this column, or by a gateway that does not pass it,
-- count as warm. Adding a nullable column without a default to the partitioned parent is a catalogue change only.
ALTER TABLE "function_invocations" ADD COLUMN IF NOT EXISTS "cold_start" BOOLEAN;
-- The error-rate check reads the last 15 minutes of every project's calls every 5 minutes. A BRIN index on the
-- time column (rows arrive in time order) serves that range for a few pages per partition, at almost no write cost.
CREATE INDEX IF NOT EXISTS "function_invocations_started_brin" ON "function_invocations" USING brin ("started_at");

-- Alert settings of a project's functions (Stage 18). No row means the defaults (owners by mail, error rate 10% over
-- at least 20 calls, failed schedules, quota). The webhook signing secret is stored encrypted.
CREATE TABLE "edge_function_alert_settings" (
    "project_id" TEXT NOT NULL,
    "notify_owners" BOOLEAN NOT NULL DEFAULT true,
    "emails" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "webhook_url" TEXT,
    "webhook_secret_enc" TEXT,
    "error_rate_enabled" BOOLEAN NOT NULL DEFAULT true,
    "error_rate_pct" INTEGER NOT NULL DEFAULT 10,
    "error_min_calls" INTEGER NOT NULL DEFAULT 20,
    "failed_schedules" BOOLEAN NOT NULL DEFAULT true,
    "quota" BOOLEAN NOT NULL DEFAULT true,
    "updated_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "edge_function_alert_settings_pkey" PRIMARY KEY ("project_id")
);
