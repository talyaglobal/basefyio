-- Migration files applied from a project's connected GitHub repository (#330).
-- Additive: a new table, nothing existing changes.
CREATE TABLE "project_repo_migrations" (
    "id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "repo" TEXT NOT NULL,
    "ref" TEXT NOT NULL,
    "git_sha" TEXT NOT NULL,
    "checksum" TEXT NOT NULL,
    "applied_by" TEXT NOT NULL,
    "duration_ms" INTEGER,
    "applied_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "project_repo_migrations_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "project_repo_migrations_project_id_path_key" ON "project_repo_migrations"("project_id", "path");

CREATE INDEX "project_repo_migrations_project_id_idx" ON "project_repo_migrations"("project_id");

ALTER TABLE "project_repo_migrations" ADD CONSTRAINT "project_repo_migrations_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
