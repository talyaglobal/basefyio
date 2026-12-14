-- Buildfyio integration on a project (expand only: nullable columns, no default, no rewrite).
-- buildfyio_token holds the project's Buildfyio API token, encrypted by the API (enc:v1:).
ALTER TABLE "projects" ADD COLUMN IF NOT EXISTS "buildfyio_token" TEXT;
ALTER TABLE "projects" ADD COLUMN IF NOT EXISTS "buildfyio_org_id" TEXT;
ALTER TABLE "projects" ADD COLUMN IF NOT EXISTS "buildfyio_project_id" TEXT;
