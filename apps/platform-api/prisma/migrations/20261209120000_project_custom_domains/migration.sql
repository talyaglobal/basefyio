-- Additive: a new table for per-project custom domains (feedback #1). No existing table changes.
-- CreateTable
CREATE TABLE "project_custom_domains" (
    "id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "hostname" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'custom',
    "status" TEXT NOT NULL DEFAULT 'pending_dns',
    "verification_token" TEXT NOT NULL,
    "last_check" JSONB,
    "last_checked_at" TIMESTAMP(3),
    "last_error" TEXT,
    "pending_since" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "verified_at" TIMESTAMP(3),
    "activated_at" TIMESTAMP(3),
    "created_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "project_custom_domains_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "project_custom_domains_hostname_key" ON "project_custom_domains"("hostname");

-- CreateIndex
CREATE INDEX "project_custom_domains_project_id_idx" ON "project_custom_domains"("project_id");

-- CreateIndex
CREATE INDEX "project_custom_domains_status_idx" ON "project_custom_domains"("status");

-- AddForeignKey
ALTER TABLE "project_custom_domains" ADD CONSTRAINT "project_custom_domains_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
