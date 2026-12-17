-- Root console: mark a team as internal (the owner's own organizations) so customer KPIs can leave it out. Additive only: one column with a default, so code that does not know it keeps working.
ALTER TABLE "teams" ADD COLUMN "is_internal" BOOLEAN NOT NULL DEFAULT false;
