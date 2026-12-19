-- ROOT alerts can be marked done (resolved), not only read. Expand only: four nullable/defaulted columns and one index.
-- ADD COLUMN with a constant default is a catalog-only change (PG 11+); old code ignores the new columns.
-- AlterTable
ALTER TABLE "root_alerts" ADD COLUMN     "is_resolved" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "resolution_note" VARCHAR(500),
ADD COLUMN     "resolved_at" TIMESTAMP(3),
ADD COLUMN     "resolved_by_id" TEXT;

-- CreateIndex
CREATE INDEX "root_alerts_is_resolved_created_at_idx" ON "root_alerts"("is_resolved", "created_at" DESC);

