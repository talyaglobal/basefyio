-- Monthly invoicing of platform-key AI usage (chat and embeddings).
-- Expand only: one new table and one nullable column, no default, no rewrite. The running version never
-- reads either, so this is safe to apply before the release that uses it.
CREATE TABLE IF NOT EXISTS "ai_usage_invoices" (
    "id" TEXT NOT NULL,
    "team_id" TEXT NOT NULL,
    "period" VARCHAR(7) NOT NULL,
    "status" VARCHAR(16) NOT NULL DEFAULT 'claimed',
    "billed_micros" BIGINT NOT NULL,
    "amount_cents" INTEGER NOT NULL,
    "event_count" INTEGER NOT NULL,
    "stripe_customer_id" TEXT NOT NULL,
    "stripe_invoice_id" TEXT,
    "stripe_invoice_item_id" TEXT,
    "last_error" VARCHAR(500),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ai_usage_invoices_pkey" PRIMARY KEY ("id")
);

-- One invoice per team and month: a rerun or a second replica can never bill the same month twice.
CREATE UNIQUE INDEX IF NOT EXISTS "ai_usage_invoices_team_id_period_key" ON "ai_usage_invoices"("team_id", "period");
CREATE UNIQUE INDEX IF NOT EXISTS "ai_usage_invoices_stripe_invoice_id_key" ON "ai_usage_invoices"("stripe_invoice_id");
CREATE INDEX IF NOT EXISTS "ai_usage_invoices_status_idx" ON "ai_usage_invoices"("status");

-- Which invoice billed an event; null = not billed yet.
ALTER TABLE "ai_usage_events" ADD COLUMN IF NOT EXISTS "invoice_id" TEXT;
CREATE INDEX IF NOT EXISTS "ai_usage_events_invoice_id_idx" ON "ai_usage_events"("invoice_id");
