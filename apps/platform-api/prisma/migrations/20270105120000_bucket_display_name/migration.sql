-- The name a bucket was created with (`user_files`, `Customer Docs`): the physical name keeps only lower-case letters,
-- digits and hyphens, so the original cannot be read back from it. Expand only: one nullable column, no data touched;
-- old code never reads or writes it. NULL (every bucket made before) means the name is read from the physical name.
-- AlterTable
ALTER TABLE "storage_bucket_owners" ADD COLUMN IF NOT EXISTS "name" TEXT;
