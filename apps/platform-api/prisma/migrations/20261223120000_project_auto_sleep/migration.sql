-- Whether the idle sweep may pause a project. Additive; every existing project stays eligible, as today.
-- Free-plan projects ignore this column (the sweep and the API enforce that).
ALTER TABLE "projects" ADD COLUMN "auto_sleep" BOOLEAN NOT NULL DEFAULT true;
