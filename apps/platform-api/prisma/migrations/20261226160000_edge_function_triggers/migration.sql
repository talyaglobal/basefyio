-- Functions, Stage 16: event triggers and their delivery queue. Additive only: two new tables, nothing existing changes.
CREATE TABLE "edge_function_triggers" (
    "id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "function_id" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "events" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "schema_name" TEXT,
    "table_name" TEXT,
    "bucket" TEXT,
    "key_columns" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "state" TEXT NOT NULL DEFAULT 'pending',
    "state_reason" TEXT,
    "max_attempts" INTEGER NOT NULL DEFAULT 5,
    "installed_at" TIMESTAMP(3),
    "last_event_at" TIMESTAMP(3),
    "created_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "edge_function_triggers_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "edge_function_triggers_project_id_idx" ON "edge_function_triggers"("project_id");
CREATE INDEX "edge_function_triggers_function_id_idx" ON "edge_function_triggers"("function_id");
CREATE INDEX "edge_function_triggers_source_enabled_idx" ON "edge_function_triggers"("source", "enabled");

CREATE TABLE "edge_function_events" (
    "id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "function_id" TEXT NOT NULL,
    "trigger_id" TEXT,
    "event_type" TEXT NOT NULL,
    "dedupe_key" TEXT,
    "payload" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "max_attempts" INTEGER NOT NULL DEFAULT 5,
    "next_attempt_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lease_until" TIMESTAMP(3),
    "lease_owner" TEXT,
    "last_http_status" INTEGER,
    "last_error" TEXT,
    "last_invocation_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "delivered_at" TIMESTAMP(3),

    CONSTRAINT "edge_function_events_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "edge_function_events_project_id_dedupe_key_key" ON "edge_function_events"("project_id", "dedupe_key");
CREATE INDEX "edge_function_events_status_next_attempt_at_idx" ON "edge_function_events"("status", "next_attempt_at");
CREATE INDEX "edge_function_events_status_lease_until_idx" ON "edge_function_events"("status", "lease_until");
CREATE INDEX "edge_function_events_function_id_status_created_at_idx" ON "edge_function_events"("function_id", "status", "created_at");
CREATE INDEX "edge_function_events_project_id_status_idx" ON "edge_function_events"("project_id", "status");
