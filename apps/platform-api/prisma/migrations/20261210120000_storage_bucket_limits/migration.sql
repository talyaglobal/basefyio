-- Per-bucket upload limits (largest file, accepted media types).
-- Additive: a new table, nothing existing changes. A bucket without a row has no bucket limit, as today.
CREATE TABLE "storage_bucket_limits" (
    "project_id" TEXT NOT NULL,
    "bucket" TEXT NOT NULL,
    "file_size_limit" BIGINT,
    "allowed_mime_types" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "updated_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "storage_bucket_limits_pkey" PRIMARY KEY ("project_id","bucket")
);
