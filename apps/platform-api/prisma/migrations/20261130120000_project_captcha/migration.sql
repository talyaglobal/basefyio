-- Per-project CAPTCHA for end-user auth routes. Off by default; additive, no data change.
ALTER TABLE "project_auth_configs" ADD COLUMN "captcha_enabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "project_auth_configs" ADD COLUMN "captcha_provider" TEXT;
ALTER TABLE "project_auth_configs" ADD COLUMN "captcha_site_key" TEXT;
ALTER TABLE "project_auth_configs" ADD COLUMN "captcha_secret_key" TEXT;
