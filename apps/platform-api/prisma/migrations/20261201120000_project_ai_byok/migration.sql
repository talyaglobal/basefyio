-- Bring-your-own AI key per project for the dashboard assistant. Additive: a new table, nothing existing changes.
CREATE TABLE "project_ai_configs" (
    "project_id" TEXT NOT NULL,
    "provider" VARCHAR(16) NOT NULL,
    "api_key_enc" TEXT NOT NULL,
    "key_last4" VARCHAR(8) NOT NULL,
    "model" VARCHAR(80),
    "updated_by" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "project_ai_configs_pkey" PRIMARY KEY ("project_id")
);

ALTER TABLE "project_ai_configs" ADD CONSTRAINT "project_ai_configs_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
