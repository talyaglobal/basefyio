-- Functions, Stage 4: cron triggers. Additive only: one new table.
CREATE TABLE "edge_function_schedules" (
    "id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "function_id" TEXT NOT NULL,
    "cron" TEXT NOT NULL,
    "payload" JSONB,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "next_run_at" TIMESTAMP(3),
    "last_run_at" TIMESTAMP(3),
    "last_status" TEXT,
    "created_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "edge_function_schedules_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "edge_function_schedules_enabled_next_run_at_idx" ON "edge_function_schedules"("enabled", "next_run_at");
CREATE INDEX "edge_function_schedules_project_id_idx" ON "edge_function_schedules"("project_id");
CREATE INDEX "edge_function_schedules_function_id_idx" ON "edge_function_schedules"("function_id");
