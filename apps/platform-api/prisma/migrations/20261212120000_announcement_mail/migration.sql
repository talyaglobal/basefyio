-- Product news / feature announcement mail.
-- Additive: one nullable column on users (NULL = subscribed) and a new log table. Existing rows are unchanged.
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "marketing_opt_out_at" TIMESTAMPTZ(6);

CREATE TABLE IF NOT EXISTS "announcement_mail_log" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "entry_slug" TEXT NOT NULL,
    "version" TEXT,
    "message_id" TEXT,
    "sent_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "announcement_mail_log_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "announcement_mail_log_user_id_entry_slug_key" ON "announcement_mail_log"("user_id", "entry_slug");
CREATE INDEX IF NOT EXISTS "announcement_mail_log_sent_at_idx" ON "announcement_mail_log"("sent_at");
