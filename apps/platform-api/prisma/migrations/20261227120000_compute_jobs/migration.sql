-- Dedicated compute (stage 1a): the queue between the API and the compute worker.
-- Additive only: one new table, nothing existing changes. Unused until DEDICATED_DB_DRIVER=kubernetes.
-- CreateTable
CREATE TABLE "compute_jobs" (
    "id" TEXT NOT NULL,
    "kind" VARCHAR(16) NOT NULL,
    "project_id" TEXT NOT NULL,
    "cluster_name" VARCHAR(63) NOT NULL,
    "idempotency_key" VARCHAR(128),
    "payload" JSONB NOT NULL DEFAULT '{}',
    "status" VARCHAR(16) NOT NULL DEFAULT 'queued',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "result" JSONB,
    "secret" TEXT,
    "error" TEXT,
    "worker_id" VARCHAR(128),
    "heartbeat_at" TIMESTAMP(3),
    "started_at" TIMESTAMP(3),
    "finished_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "compute_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "compute_jobs_idempotency_key_key" ON "compute_jobs"("idempotency_key");

-- CreateIndex
CREATE INDEX "compute_jobs_status_created_at_idx" ON "compute_jobs"("status", "created_at");

-- CreateIndex
CREATE INDEX "compute_jobs_cluster_name_status_idx" ON "compute_jobs"("cluster_name", "status");

-- CreateIndex
CREATE INDEX "compute_jobs_project_id_idx" ON "compute_jobs"("project_id");

