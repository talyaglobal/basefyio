import { Pool } from 'pg';
// `drop database … with (force)` can still meet a connection that is closing; the API runs with this guard too.
import '../../common/pg/install-pg-idle-error-guard';
import { canonicalBucketName } from './bucket-names';
import { SELECT_BUCKET_IDS_SQL } from './storage-catalog.sql';

/** The database and the API agree on which names lead to the same bucket. */
const url = process.env.MIGRATION_PG_TEST_URL;
const d = url ? describe : describe.skip;

d('bucket names in the catalog (real PostgreSQL)', () => {
  const db = `bucket_names_${process.pid}`;
  let admin: Pool;
  let pool: Pool;

  beforeAll(async () => {
    admin = new Pool({ connectionString: url, max: 1 });
    await admin.query(`create database ${db}`);
    const u = new URL(url!);
    u.pathname = `/${db}`;
    pool = new Pool({ connectionString: u.toString(), max: 1 });
    await pool.query(`create schema storage; create table storage.buckets (id text primary key, created_at timestamptz);
      insert into storage.buckets values ('MY-FILES', '2026-02-01'), ('My_Files', '2026-01-01'), ('my-files-2', '2025-01-01'), ('plain', '2025-01-01')`);
  });
  afterAll(async () => {
    await pool?.end();
    await admin?.query(`drop database if exists ${db} with (force)`);
    await admin?.end();
  });

  const ids = async (name: string) => (await pool.query(SELECT_BUCKET_IDS_SQL, [canonicalBucketName(name)])).rows.map((r) => r.id);

  it('finds the row of every spelling, the first created one first', async () => {
    for (const name of ['my-files', 'My_Files', 'MY.FILES']) expect(await ids(name)).toEqual(['My_Files', 'MY-FILES']);
    expect(await ids('PLAIN')).toEqual(['plain']);
    expect(await ids('none')).toEqual([]);
  });
});
