jest.mock('./projects.service', () => ({ ProjectsService: class {} }));
jest.mock('../auth/keycloak-admin.service', () => ({ KeycloakAdminService: class {} }));

import { Logger } from '@nestjs/common';
import { Pool } from 'pg';
import { SupabaseImportService } from './supabase-import.service';
import { pageWidthSql, planPageReads } from './supabase-copy.util';

/**
 * The direct database copy reads pages of rows into memory (SEC-65). A row is measured on the server before it is
 * read: one above MIGRATION_SOURCE_MAX_ROW_BYTES is skipped with a warning, and a page whose rows together pass that
 * size is read in smaller batches, so no single read holds more than the cap (or one row up to it).
 */
jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);

const MiB = 1024 * 1024;
afterEach(() => {
  delete process.env.MIGRATION_SOURCE_MAX_ROW_BYTES;
});

function service() {
  const svc: any = new SupabaseImportService({} as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any);
  const inserted: number[] = [];
  svc.insertSingleRow = jest.fn(async (_c: unknown, _t: string, _k: string[], row: { id: number }) => inserted.push(Number(row.id)));
  const dest = { connect: async () => ({ query: async () => ({ rows: [] }), release: () => undefined }) };
  return { svc, inserted, dest };
}

const COLUMNS = [
  { column_name: 'id', data_type: 'integer' },
  { column_name: 'body', data_type: 'text' },
];

describe('planPageReads', () => {
  const w = (...sizes: number[]) => sizes.map((size, i) => ({ t: `(0,${i + 1})`, w: size }));

  it('reads a normal page whole, with the query it always used', () => {
    expect(planPageReads(w(100, 200, 300), 1000)).toEqual({ whole: true, batches: [], skipped: [] });
  });

  it('skips a row above the cap and reads the rest by row, in batches under the cap', () => {
    expect(planPageReads(w(400, 2000, 400, 400, 100), 1000)).toEqual({
      whole: false,
      skipped: ['(0,2)'],
      batches: [['(0,1)', '(0,3)'], ['(0,4)', '(0,5)']],
    });
  });

  it('a row of exactly the cap is read alone', () => {
    expect(planPageReads(w(1000, 1), 1000)).toEqual({ whole: false, skipped: [], batches: [['(0,1)'], ['(0,2)']] });
  });

  it('measures each value without reading it: stored size, and the text length only for a large stored value', () => {
    const sql = pageWidthSql('items', COLUMNS);
    expect(sql).toContain('ORDER BY ctid LIMIT $1 OFFSET $2');
    expect(sql).toContain('pg_column_size("body")');
    expect(sql).toContain('octet_length(("body")::text)');
  });
});

describe('copyTableDataFromDirectPostgres with a fake source', () => {
  // Five rows; the third holds a value far above the cap (it compresses well, so it is small on disk).
  const ROWS = [1, 2, 3, 4, 5].map((id) => ({ id, body: `row ${id}` }));
  const WIDTH: Record<number, number> = { 1: 10, 2: 10, 3: 900 * MiB, 4: 10, 5: 10 };

  function fakeSource() {
    const reads: string[] = [];
    const client = {
      query: jest.fn(async (sql: string, params: any[]) => {
        if (sql.includes('pg_column_size')) {
          const [limit, offset] = params;
          return { rows: ROWS.slice(offset, offset + limit).map((r) => ({ t: `(0,${r.id})`, w: String(WIDTH[r.id]) })) };
        }
        if (sql.includes('ctid = ANY')) {
          reads.push(`by row: ${params[0].join(' ')}`);
          const ids = new Set(params[0].map((t: string) => Number(t.slice(3, -1))));
          return { rows: ROWS.filter((r) => ids.has(r.id)) };
        }
        const [limit, offset] = params;
        reads.push(`page ${offset}`);
        return { rows: ROWS.slice(offset, offset + limit) };
      }),
      release: () => undefined,
    };
    return { pool: { connect: async () => client }, reads };
  }

  it('skips the oversized row with a warning and copies every other row', async () => {
    process.env.MIGRATION_SOURCE_MAX_ROW_BYTES = String(256 * MiB);
    const { svc, inserted, dest } = service();
    const src = fakeSource();
    const warnings: string[] = [];
    const n = await svc.copyTableDataFromDirectPostgres(src.pool, dest, 'items', COLUMNS, (m: string) => warnings.push(m));
    expect(n).toBe(4);
    expect(inserted).toEqual([1, 2, 4, 5]);
    expect(src.reads).toEqual(['by row: (0,1) (0,2) (0,4) (0,5)']);
    expect(warnings).toEqual(['Table "items": 1 row(s) larger than 256 MB were not copied.']);
  });

  it('a table of normal rows is read with the page query it always used', async () => {
    process.env.MIGRATION_SOURCE_MAX_ROW_BYTES = String(1000 * MiB);
    const { svc, inserted, dest } = service();
    const src = fakeSource();
    const n = await svc.copyTableDataFromDirectPostgres(src.pool, dest, 'items', COLUMNS);
    expect(n).toBe(5);
    expect(inserted).toEqual([1, 2, 3, 4, 5]);
    expect(src.reads).toEqual(['page 0']);
  });
});

describe('source pools', () => {
  afterEach(() => delete process.env.MIGRATION_SOURCE_QUERY_TIMEOUT_MS);
  const params = { host: 'db.abcdefghijklmnopqrst.supabase.co', port: 5432, user: 'postgres', password: 'pw', database: 'postgres', max: 3, connectionTimeoutMillis: 20_000, statement_timeout: 120_000 };

  it('every query to the source has a client-side time limit (15 minutes unless configured)', () => {
    const { svc } = service();
    expect(svc.sourcePoolConfig(params).query_timeout).toBe(15 * 60_000);
    process.env.MIGRATION_SOURCE_QUERY_TIMEOUT_MS = '30000';
    expect(svc.sourcePoolConfig(params).query_timeout).toBe(30_000);
    expect(svc.sourcePoolConfig(params).statement_timeout).toBe(120_000);
  });
});

const url = process.env.MIGRATION_PG_TEST_URL;
(url ? describe : describe.skip)('against a real PostgreSQL (MIGRATION_PG_TEST_URL)', () => {
  let pool: Pool;
  beforeAll(async () => {
    pool = new Pool({ connectionString: url, max: 2 });
    await pool.query(`drop table if exists public.sec65_rows`);
    await pool.query(`create table public.sec65_rows (id int primary key, body text)`);
    // 40 MB of one letter is about half a megabyte on disk once compressed.
    await pool.query(`insert into public.sec65_rows select g, case when g = 2 then repeat('a', 40 * 1024 * 1024) else 'small ' || g end from generate_series(1, 4) g`);
  }, 60_000);
  afterAll(async () => {
    await pool?.query(`drop table if exists public.sec65_rows`).catch(() => undefined);
    await pool?.end();
  });

  it('measures the uncompressed size on the server and leaves the large row there', async () => {
    process.env.MIGRATION_SOURCE_MAX_ROW_BYTES = String(8 * MiB);
    const { svc, inserted, dest } = service();
    const warnings: string[] = [];
    const n = await svc.copyTableDataFromDirectPostgres(pool, dest, 'sec65_rows', COLUMNS, (m: string) => warnings.push(m));
    expect(n).toBe(3);
    expect(inserted.sort()).toEqual([1, 3, 4]);
    expect(warnings[0]).toMatch(/1 row\(s\) larger than 8 MB were not copied/);
  }, 60_000);
});
