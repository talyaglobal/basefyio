-- Per-project database TLS (stage 2 of the database TLS plan). Additive: one new table, nothing else changes.
-- Rows are written only while DB_TLS_HOST_SUFFIX is set; private keys are stored encrypted by the API.

-- CreateTable
CREATE TABLE "project_db_certificates" (
    "project_id" TEXT NOT NULL,
    "host" TEXT NOT NULL,
    "ca_cert_pem" TEXT NOT NULL,
    "ca_key_enc" TEXT NOT NULL,
    "ca_fingerprint_sha256" TEXT NOT NULL,
    "ca_expires_at" TIMESTAMP(3) NOT NULL,
    "leaf_cert_pem" TEXT NOT NULL,
    "leaf_key_enc" TEXT NOT NULL,
    "leaf_issued_at" TIMESTAMP(3) NOT NULL,
    "leaf_expires_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "project_db_certificates_pkey" PRIMARY KEY ("project_id")
);

-- CreateIndex
CREATE INDEX "project_db_certificates_leaf_expires_at_idx" ON "project_db_certificates"("leaf_expires_at");

-- AddForeignKey
ALTER TABLE "project_db_certificates" ADD CONSTRAINT "project_db_certificates_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

