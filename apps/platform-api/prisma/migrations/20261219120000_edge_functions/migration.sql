-- Functions, Stage 1: the control plane (functions, versions, function secrets).
-- Additive: three new tables, nothing existing changes. Every route that uses them stays closed until all
-- four gates are open (EDGE_FUNCTIONS_ENABLED, features.edge_functions, modules.edge_functions, the plan).
-- CreateTable
CREATE TABLE "edge_functions" (
    "id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "auth_mode" TEXT NOT NULL DEFAULT 'key',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "active_version_id" TEXT,
    "limits" JSONB,
    "created_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "edge_functions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "edge_function_versions" (
    "id" TEXT NOT NULL,
    "function_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "source_key" TEXT NOT NULL,
    "source_sha256" TEXT NOT NULL,
    "source_size" INTEGER NOT NULL,
    "file_count" INTEGER NOT NULL,
    "unpacked_size" INTEGER NOT NULL,
    "entrypoint" TEXT NOT NULL DEFAULT 'index.ts',
    "bundle_key" TEXT,
    "bundle_sha256" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "build_log" TEXT,
    "created_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "built_at" TIMESTAMP(3),

    CONSTRAINT "edge_function_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "project_function_secrets" (
    "id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "value_enc" TEXT NOT NULL,
    "digest" TEXT NOT NULL,
    "created_by" TEXT,
    "updated_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "project_function_secrets_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "edge_functions_project_id_idx" ON "edge_functions"("project_id");

-- CreateIndex
CREATE UNIQUE INDEX "edge_functions_project_id_slug_key" ON "edge_functions"("project_id", "slug");

-- CreateIndex
CREATE INDEX "edge_function_versions_project_id_idx" ON "edge_function_versions"("project_id");

-- CreateIndex
CREATE UNIQUE INDEX "edge_function_versions_function_id_number_key" ON "edge_function_versions"("function_id", "number");

-- CreateIndex
CREATE INDEX "project_function_secrets_project_id_idx" ON "project_function_secrets"("project_id");

-- CreateIndex
CREATE UNIQUE INDEX "project_function_secrets_project_id_name_key" ON "project_function_secrets"("project_id", "name");

-- AddForeignKey
ALTER TABLE "edge_function_versions" ADD CONSTRAINT "edge_function_versions_function_id_fkey" FOREIGN KEY ("function_id") REFERENCES "edge_functions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

