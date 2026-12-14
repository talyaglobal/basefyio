-- Buildfyio integration on a team (expand only: nullable columns, no default, no rewrite).
-- buildfyio_token holds the team's Buildfyio API token, encrypted by the API (enc:v1:);
-- projects of the team without a token of their own use it.
ALTER TABLE "teams" ADD COLUMN IF NOT EXISTS "buildfyio_token" TEXT;
ALTER TABLE "teams" ADD COLUMN IF NOT EXISTS "buildfyio_user" TEXT;
