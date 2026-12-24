-- Usage per project and UTC day, behind the charts of the dashboard overview.
-- Written together with the monthly figures of project_usage; kept 13 months.
-- Expand only: a new table, nothing existing is touched.
CREATE TABLE IF NOT EXISTS "project_usage_days" (
    "project_id" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "team_id" TEXT NOT NULL,
    "api_requests" BIGINT NOT NULL DEFAULT 0,
    "bandwidth_bytes" BIGINT NOT NULL DEFAULT 0,
    "function_invocations" BIGINT NOT NULL DEFAULT 0,
    "db_size_bytes" BIGINT,
    "storage_bytes" BIGINT,

    CONSTRAINT "project_usage_days_pkey" PRIMARY KEY ("project_id", "date"),
    CONSTRAINT "project_usage_days_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "project_usage_days_team_id_date_idx" ON "project_usage_days"("team_id", "date");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "project_usage_days_date_idx" ON "project_usage_days"("date");
