-- Feedback gets an "Awaiting reply" status (the reporter has to answer). Expand only: one new enum value, no data touched.
-- ALTER TYPE ... ADD VALUE cannot run inside a transaction block on PG < 12 and the value cannot be used in the same
-- transaction; nothing here uses it, and old code never writes it.
-- AlterEnum
ALTER TYPE "FeedbackStatus" ADD VALUE IF NOT EXISTS 'AWAITING_REPLY';
