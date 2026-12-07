// node --test scripts/ops/test/
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkMigrationSql, checkMigrationChanges, splitStatements, stripSql } from '../migration-guard.mjs';

const rules = (sql, severity = 'block') => checkMigrationSql(sql).filter((f) => f.severity === severity).map((f) => f.rule);

test('additive migrations pass', () => {
  const sql = `
    -- Additive: a new table and a nullable column
    CREATE TABLE "storage_bucket_limits" ("project_id" TEXT NOT NULL, "bucket" TEXT NOT NULL,
      CONSTRAINT "storage_bucket_limits_pkey" PRIMARY KEY ("project_id","bucket"));
    ALTER TABLE "projects" ADD COLUMN "captcha" JSONB;
    ALTER TABLE "projects" ADD COLUMN "flag" BOOLEAN NOT NULL DEFAULT false;
    CREATE INDEX "idx" ON "projects"("flag");
    ALTER TABLE "projects" ALTER COLUMN "name" DROP NOT NULL;`;
  assert.deepEqual(rules(sql), []);
});

test('the real migrations in the repo pass, except the one known widening (sanity of the rules)', async () => {
  const { readdirSync, readFileSync, existsSync } = await import('node:fs');
  const dir = new URL('../../../apps/platform-api/prisma/migrations/', import.meta.url);
  // A VARCHAR widening is safe for the old version, but the checker cannot see the previous
  // type from the SQL text alone, so it blocks every type change; such a release needs
  // --allow-destructive with a note. These two are the only ones in the history.
  const known = {
    '20261124120000_extra_role_memberships_settings': ['change-type'],
    '20261124140000_extra_role_groups': ['change-type'],
  };
  for (const name of readdirSync(dir)) {
    if (name === '0_baseline') continue;
    const f = new URL(`${name}/migration.sql`, dir);
    if (!existsSync(f)) continue;
    assert.deepEqual(rules(readFileSync(f, 'utf8')), known[name] ?? [], name);
  }
});

test('drops are blocked', () => {
  assert.deepEqual(rules('DROP TABLE "old";'), ['drop-object']);
  assert.deepEqual(rules('ALTER TABLE "t" DROP COLUMN "c";'), ['drop-column']);
  assert.deepEqual(rules('ALTER TABLE "t" ADD COLUMN "a" TEXT, DROP COLUMN "c";'), ['drop-column']);
  assert.deepEqual(rules('DROP TYPE "Role";'), ['drop-object']);
});

test('renames, type changes, not-null and default removal are blocked', () => {
  assert.deepEqual(rules('ALTER TABLE "t" RENAME COLUMN "a" TO "b";'), ['rename']);
  assert.deepEqual(rules('ALTER TABLE "t" RENAME TO "u";'), ['rename']);
  assert.deepEqual(rules('ALTER TYPE "Role" RENAME VALUE \'A\' TO \'B\';'), ['rename']);
  assert.deepEqual(rules('ALTER TABLE "t" ALTER COLUMN "a" SET DATA TYPE INTEGER;'), ['change-type']);
  assert.deepEqual(rules('ALTER TABLE "t" ALTER COLUMN "a" TYPE VARCHAR(10);'), ['change-type']);
  assert.deepEqual(rules('ALTER TABLE "t" ALTER COLUMN "a" SET NOT NULL;'), ['set-not-null']);
  assert.deepEqual(rules('ALTER TABLE "t" ALTER COLUMN "a" DROP DEFAULT;'), ['drop-default']);
  assert.deepEqual(rules('ALTER TABLE "t" ADD COLUMN "a" TEXT NOT NULL;'), ['add-not-null-without-default']);
});

test('row removal is blocked, backfill only warned', () => {
  assert.deepEqual(rules('TRUNCATE "t";'), ['truncate']);
  assert.deepEqual(rules('DELETE FROM "t" WHERE x = 1;'), ['delete-rows']);
  assert.deepEqual(rules('UPDATE "t" SET a = 1;'), []);
  assert.deepEqual(rules('UPDATE "t" SET a = 1;', 'warn'), ['update-rows']);
});

test('constraints and index drops are warnings, not blocks', () => {
  const sql = `ALTER TABLE "t" ADD CONSTRAINT "fk" FOREIGN KEY ("a") REFERENCES "u"("id");
    ALTER TABLE "t" DROP CONSTRAINT "old_fk";
    DROP INDEX "i";
    CREATE UNIQUE INDEX "u" ON "t"("a");
    ALTER TABLE "t" RENAME CONSTRAINT "a_pkey" TO "b_pkey";`;
  assert.deepEqual(rules(sql), []);
  assert.deepEqual(rules(sql, 'warn').sort(), ['add-constraint', 'drop-constraint', 'drop-index', 'rename-constraint', 'unique-index']);
});

test('constraints on a table created in the same migration are not warned about', () => {
  const sql = `CREATE TABLE "n" ("id" TEXT, "p" TEXT);
    CREATE UNIQUE INDEX "n_id_key" ON "n"("id");
    ALTER TABLE "n" ADD CONSTRAINT "n_p_fkey" FOREIGN KEY ("p") REFERENCES "projects"("id");`;
  assert.deepEqual(checkMigrationSql(sql), []);
});

test('text inside comments and string literals never matches', () => {
  const sql = `-- this migration does not drop column "x"
    /* DROP TABLE "y" */
    COMMENT ON COLUMN "t"."a" IS 'rename to b later; DROP COLUMN in v2';
    INSERT INTO "t" ("a") VALUES ('DELETE FROM everything');`;
  assert.deepEqual(rules(sql), []);
  assert.equal(stripSql("a 'x''y' b"), "a '' b");
});

test('procedural bodies are flagged for a read', () => {
  const sql = 'DO $$ BEGIN EXECUTE \'drop\'; END $$;';
  assert.deepEqual(rules(sql, 'warn'), ['procedural-body']);
  assert.equal(splitStatements(sql).length, 1);
});

test('changes to existing migrations are blocked; added files are read', () => {
  const read = (p) => (p.includes('bad') ? 'ALTER TABLE "t" DROP COLUMN "c";' : 'CREATE TABLE "n" ("id" TEXT);');
  const ok = checkMigrationChanges(['A\tapps/platform-api/prisma/migrations/2_new/migration.sql', ''], read);
  assert.equal(ok.blocked, false);
  const bad = checkMigrationChanges(['A\tapps/platform-api/prisma/migrations/3_bad/migration.sql'], read);
  assert.equal(bad.blocked, true);
  const edited = checkMigrationChanges(['M\tapps/platform-api/prisma/migrations/1_old/migration.sql'], read);
  assert.equal(edited.blocked, true);
  assert.equal(edited.files[0].findings[0].rule, 'edited-migration');
  const lock = checkMigrationChanges(['M\tapps/platform-api/prisma/migrations/migration_lock.toml'], read);
  assert.deepEqual(lock.files, []);
});
