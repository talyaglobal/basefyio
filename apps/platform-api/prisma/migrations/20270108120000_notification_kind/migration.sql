-- What a bell notification says, as data beside its English text: the dashboard writes it in the reader's language.
-- Expand only: nullable columns, no default, no data touched; old code never reads or writes them. NULL means a row
-- stored before, which is shown with its stored text.
-- AlterTable
ALTER TABLE "notifications" ADD COLUMN IF NOT EXISTS "kind" TEXT;
ALTER TABLE "notifications" ADD COLUMN IF NOT EXISTS "params" JSONB;
