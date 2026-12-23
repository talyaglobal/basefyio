import { readFileSync } from 'fs';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadSchema, schemaToSql, schemaToTypes, type DatabaseSchema } from './schema.js';

/**
 * Against a real Postgres: CLI_TEST_DATABASE_URL names a server where the test may create and drop
 * its own two databases (CI starts one; locally the suite is skipped without it).
 */
const server = process.env.CLI_TEST_DATABASE_URL;
const names = ['bf_cli_schema_src', 'bf_cli_schema_dst'];
const urlOf = (db: string) => {
  const url = new URL(server!);
  url.pathname = `/${db}`;
  return url.toString();
};
async function run(url: string, ...sql: string[]) {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    const out = [];
    for (const q of sql) out.push(await client.query(q));
    return out;
  } finally {
    await client.end();
  }
}

describe.skipIf(!server)('schema of a real database', () => {
  const [src, dst] = names;
  let schema: DatabaseSchema;
  let sql: string;

  beforeAll(async () => {
    await run(server!, ...names.flatMap((n) => [`DROP DATABASE IF EXISTS ${n}`, `CREATE DATABASE ${n}`]));
    await run(urlOf(src), readFileSync(new URL('./__fixtures__/schema.sql', import.meta.url), 'utf8'));
    await run(
      urlOf(dst),
      `CREATE EXTENSION citext; CREATE SCHEMA auth;
       CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULL::uuid $$`,
    );
    schema = await loadSchema(urlOf(src));
    sql = schemaToSql(schema);
  }, 60_000);

  afterAll(async () => {
    await run(server!, ...names.map((n) => `DROP DATABASE IF EXISTS ${n}`));
  });

  it('recreates the same schema in an empty database, and can run again', async () => {
    await run(urlOf(dst), sql, sql);
    const copy = await loadSchema(urlOf(dst));
    expect(schemaToSql({ ...copy, skipped: schema.skipped })).toBe(sql);
    expect(schemaToTypes(copy)).toBe(schemaToTypes(schema));
  }, 60_000);

  it('gives the partitions of a table its indexes', async () => {
    const [{ rows }] = await run(urlOf(dst), `SELECT indexdef FROM pg_indexes WHERE tablename = 'events_2026' AND indexdef LIKE '%(day)'`);
    expect(rows).toHaveLength(1);
  });

  it('does not mix in a table of the same name from another schema', () => {
    const users = schema.tables.find((t) => t.name === 'users')!;
    expect(users.columns.map((c) => c.name)).toEqual(['id', 'email', 'name', 'at', 'role']);
    expect(sql).not.toContain('secret');
  });

  it('keeps what protects the rows', () => {
    expect(sql).toContain('CREATE OR REPLACE VIEW public."z_base" WITH (security_invoker=true)');
    expect(sql).toContain('ALTER TABLE public."users" ENABLE ROW LEVEL SECURITY;');
    expect(sql).toContain('CREATE POLICY "own items" ON public."Order Items" AS RESTRICTIVE');
    expect(sql).toContain('-- Not included: aggregate total');
  });
});
