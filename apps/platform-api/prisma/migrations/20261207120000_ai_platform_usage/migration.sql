-- Metering for AI calls that run on the platform's own provider keys.
-- Additive only: one new table. Nothing reads it until AI_PLATFORM_METERING_ENABLED is on.
CREATE TABLE "ai_usage_events" (
    "id" TEXT NOT NULL,
    "project_id" TEXT,
    "team_id" TEXT NOT NULL,
    "user_id" TEXT,
    "provider" VARCHAR(16) NOT NULL,
    "model" VARCHAR(80) NOT NULL,
    "input_tokens" INTEGER NOT NULL,
    "output_tokens" INTEGER NOT NULL,
    -- USD micro-dollars (1e-6 USD): the provider's price for the call, and what we bill (cost x markup).
    "cost_micros" BIGINT NOT NULL,
    "billed_micros" BIGINT NOT NULL,
    "markup" DECIMAL(6,3) NOT NULL,
    "price_version" VARCHAR(32) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_usage_events_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ai_usage_events_team_id_created_at_idx" ON "ai_usage_events"("team_id", "created_at");
CREATE INDEX "ai_usage_events_project_id_created_at_idx" ON "ai_usage_events"("project_id", "created_at");
