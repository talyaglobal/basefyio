-- The interface language a user chose (packages/i18n codes). Expand only: one nullable column, no data touched;
-- old code never reads or writes it. NULL means no choice yet, so the language is detected per request.
-- AlterTable
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "locale" TEXT;
