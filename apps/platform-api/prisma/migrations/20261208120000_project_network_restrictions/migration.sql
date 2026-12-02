-- Per-project network restrictions for direct database connections (IP allowlist, TLS required).
-- Additive: a new table, nothing existing changes. A project without a row is unrestricted, as today.
CREATE TABLE "project_network_restrictions" (
    "project_id" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "allowed_cidrs" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "tls_required" BOOLEAN NOT NULL DEFAULT false,
    "updated_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "project_network_restrictions_pkey" PRIMARY KEY ("project_id")
);

ALTER TABLE "project_network_restrictions" ADD CONSTRAINT "project_network_restrictions_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
