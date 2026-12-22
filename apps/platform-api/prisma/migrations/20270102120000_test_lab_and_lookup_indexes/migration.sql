-- Root console Tests page (test_runs, test_cases) and indexes for lookups that scanned the whole table
-- (audit 2026-12-21, item 6). Additive only: no data is touched and old code never reads the new tables.
-- CreateTable
CREATE TABLE "test_runs" (
    "id" TEXT NOT NULL,
    "label" VARCHAR(200) NOT NULL,
    "environment" VARCHAR(20) NOT NULL DEFAULT 'local',
    "status" VARCHAR(20) NOT NULL,
    "version" VARCHAR(20),
    "commit_sha" VARCHAR(40),
    "branch" VARCHAR(200),
    "passed" INTEGER NOT NULL DEFAULT 0,
    "failed" INTEGER NOT NULL DEFAULT 0,
    "skipped" INTEGER NOT NULL DEFAULT 0,
    "started_at" TIMESTAMP(3) NOT NULL,
    "finished_at" TIMESTAMP(3) NOT NULL,
    "suites" JSONB NOT NULL DEFAULT '[]',

    CONSTRAINT "test_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "test_cases" (
    "id" VARCHAR(40) NOT NULL,
    "sprint" VARCHAR(80) NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "area" VARCHAR(40) NOT NULL,
    "title" VARCHAR(300) NOT NULL,
    "expected" TEXT NOT NULL DEFAULT '',
    "status" VARCHAR(20) NOT NULL DEFAULT 'planned',
    "note" TEXT NOT NULL DEFAULT '',
    "commit_sha" VARCHAR(40),
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "test_cases_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "test_runs_started_at_idx" ON "test_runs"("started_at" DESC);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "test_cases_sprint_sort_order_idx" ON "test_cases"("sprint", "sort_order");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "team_members_user_id_idx" ON "team_members"("user_id");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "projects_team_id_status_idx" ON "projects"("team_id", "status");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "projects_status_idx" ON "projects"("status");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "projects_anon_key_idx" ON "projects"("anon_key");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "projects_service_key_idx" ON "projects"("service_key");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "projects_folder_id_idx" ON "projects"("folder_id");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "project_folders_team_id_idx" ON "project_folders"("team_id");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "subscriptions_plan_id_idx" ON "subscriptions"("plan_id");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "invoices_team_id_created_at_idx" ON "invoices"("team_id", "created_at");

