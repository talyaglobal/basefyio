-- #328: per-project switch for the auth.users copy kept in the project database.
-- Additive: two new columns, off (false / NULL) for every existing project.
ALTER TABLE "projects" ADD COLUMN "auth_users_sync" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "projects" ADD COLUMN "auth_users_synced_at" TIMESTAMP(3);
