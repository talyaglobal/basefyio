-- Async project creation (#287, #331).
-- Additive: two new enum values and two nullable columns. Existing rows are unchanged.
ALTER TYPE "ProjectStatus" ADD VALUE IF NOT EXISTS 'PROVISIONING';
ALTER TYPE "ProjectStatus" ADD VALUE IF NOT EXISTS 'FAILED';

ALTER TABLE "projects" ADD COLUMN IF NOT EXISTS "provisioning_state" JSONB;
ALTER TABLE "projects" ADD COLUMN IF NOT EXISTS "provisioning_error" TEXT;
