-- Functions, Stage 2 and 3. Additive only: one nullable column, new columns with defaults, new tables.

-- Bytes of a built bundle, counted in the project's artefact quota.
ALTER TABLE "edge_function_versions" ADD COLUMN "bundle_size" INTEGER;
