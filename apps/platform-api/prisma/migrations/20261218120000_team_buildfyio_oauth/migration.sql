-- Buildfyio OAuth on a team (expand only: nullable columns, no default, no rewrite).
-- buildfyio_refresh_token holds the rotating OAuth refresh token, encrypted by the API (enc:v1:);
-- buildfyio_token_expires_at is when the access token in buildfyio_token expires;
-- buildfyio_auth_method is 'oauth' or 'token' (null: a pasted token from before OAuth).
ALTER TABLE "teams" ADD COLUMN IF NOT EXISTS "buildfyio_refresh_token" TEXT;
ALTER TABLE "teams" ADD COLUMN IF NOT EXISTS "buildfyio_token_expires_at" TIMESTAMP(3);
ALTER TABLE "teams" ADD COLUMN IF NOT EXISTS "buildfyio_auth_method" TEXT;
