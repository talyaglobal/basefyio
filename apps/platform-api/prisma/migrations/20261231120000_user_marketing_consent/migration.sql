-- Explicit marketing consent is stored in the platform DB so mail can be gated on it.
-- No backfill: nobody has consented before this column existed, and nobody gets product news until they opt in.
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "marketing_consent_at" TIMESTAMPTZ(6);
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "marketing_consent_source" VARCHAR(40);
