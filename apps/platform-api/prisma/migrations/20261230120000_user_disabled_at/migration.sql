-- A deactivated account's platform API tokens are refused (audit 2026-12-21). Expand only: one nullable column,
-- no data touched; old code never reads or writes it.
-- AlterTable
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "disabled_at" TIMESTAMPTZ(6);
