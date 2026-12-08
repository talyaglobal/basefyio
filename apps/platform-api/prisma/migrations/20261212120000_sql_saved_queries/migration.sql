-- Saved queries for the SQL editor (#41), shared with the project's team.
-- Additive: a new table, nothing existing changes.
CREATE TABLE "sql_saved_queries" (
    "id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "created_by" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "query" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sql_saved_queries_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "sql_saved_queries_project_id_idx" ON "sql_saved_queries"("project_id");

ALTER TABLE "sql_saved_queries" ADD CONSTRAINT "sql_saved_queries_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
