-- Functions, Stage 15: per-function invocation options (CORS, per-address rate limit). Additive only: one nullable
-- column; null keeps the platform's defaults, so existing functions behave as before and older API versions ignore it.
ALTER TABLE "edge_functions" ADD COLUMN IF NOT EXISTS "invoke_options" JSONB;
