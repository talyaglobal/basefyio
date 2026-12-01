-- #161: the assistant panel saves which mode a turn was written in and its structured extras
-- (agent steps). Additive and nullable; turns saved before stay null (no backfill, owner decision).
-- AlterTable
ALTER TABLE "ai_chat_messages" ADD COLUMN     "metadata" JSONB,
ADD COLUMN     "mode" VARCHAR(16);
