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

  it('measures every value at the length it is read with, whatever its stored (compressed) size', () => {
    const sql = pageWidthSql('items', COLUMNS);
    expect(sql).toContain('ORDER BY tableoid, ctid LIMIT $1 OFFSET $2');
    expect(sql).toContain('octet_length(("body")::text)');
    expect(sql).toContain('octet_length(("id")::text)');
    // The stored size of a compressed value is no measure of what is read.
    expect(sql).not.toContain('pg_column_size');
  });
});

describe('copyTableDataFromDirectPostgres with a fake source', () => {
  // Five rows; the third holds a value far above the cap (it compresses well, so it is small on disk).
  const ROWS = [1, 2, 3, 4, 5].map((id) => ({ id, body: `row ${id}` }));
  const WIDTH: Record<number, number> = { 1: 10, 2: 10, 3: 900 * MiB, 4: 10, 5: 10 };

  function fakeSource(opts: { vanish?: number } = {}) {
    const reads: string[] = [];
    const statements: string[] = [];
    const client = {
      query: jest.fn(async (sql: string, params: any[]) => {
        if (/^(BEGIN|COMMIT|ROLLBACK)/.test(sql)) {
          statements.push(sql);
          return { rows: [] };
        }
        statements.push(sql.startsWith('SELECT tableoid') ? 'measure' : 'read');
        if (sql.startsWith('SELECT tableoid')) {
          const [limit, offset] = params;
          return { rows: ROWS.slice(offset, offset + limit).map((r) => ({ t: `(0,${r.id})`, w: String(WIDTH[r.id]) })) };
        }
        if (sql.includes('ctid = ANY')) {
          reads.push(`by row: ${params[0].join(' ')}`);
          const ids = new Set(params[0].map((t: string) => Number(t.slice(3, -1))));
          return { rows: ROWS.filter((r) => ids.has(r.id) && r.id !== opts.vanish) };
        }
        const [limit, offset] = params;
        reads.push(`page ${offset}`);
        return { rows: ROWS.slice(offset, offset + limit) };
      }),
      release: () => undefined,
    };
    let connects = 0;
    return {
      pool: {
        connect: async () => {
          connects++;
          return client;
        },
      },
      reads,
      statements,
      connects: () => connects,
    };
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

  it('measures and reads a page in one read-only snapshot on one connection', async () => {
    process.env.MIGRATION_SOURCE_MAX_ROW_BYTES = String(256 * MiB);
    const { svc, dest } = service();
    const src = fakeSource();
    await svc.copyTableDataFromDirectPostgres(src.pool, dest, 'items', COLUMNS, () => undefined);
    expect(src.connects()).toBe(1);
    expect(src.statements).toEqual(['BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY', 'measure', 'read', 'COMMIT']);
  });

  it('counts a measured row that the batched read did not return, and says so', async () => {
    process.env.MIGRATION_SOURCE_MAX_ROW_BYTES = String(256 * MiB);
    const { svc, inserted, dest } = service();
    const src = fakeSource({ vanish: 4 });
    const warnings: string[] = [];
    const n = await svc.copyTableDataFromDirectPostgres(src.pool, dest, 'items', COLUMNS, (m: string) => warnings.push(m));
    expect(n).toBe(3);
    expect(inserted).toEqual([1, 2, 5]);
    expect(warnings).toEqual([
      'Table "items": 1 row(s) larger than 256 MB were not copied.',
      'Table "items": 1 row(s) measured on the source were not returned when read, and were not copied.',
    ]);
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

  it('sizes batches by the decompressed width, not the much smaller stored size of compressible values', async () => {
    // Twelve values of one repeated letter compress to a few KB each on disk; read, each row is about 6 MB, and the
    // fifth about 48 MB. Counted at stored size the whole page looks like well under a megabyte.
    const cols = Array.from({ length: 12 }, (_, i) => `c${i + 1}`);
    await pool.query(`create table if not exists public.sec65_wide (id int primary key, ${cols.map((c) => `${c} text`).join(', ')})`);
    await pool.query(`delete from public.sec65_wide`);
    await pool.query(
      `insert into public.sec65_wide select g, ${cols
        .map(() => `repeat('x', (case when g = 5 then 4 * 1024 * 1024 else 512 * 1024 end))`)
        .join(', ')} from generate_series(1, 5) g`,
    );
    const stored = await pool.query(`select sum(pg_column_size(c1) * 12)::bigint as s from public.sec65_wide`);
    expect(Number(stored.rows[0].s)).toBeLessThan(2 * MiB);
    process.env.MIGRATION_SOURCE_MAX_ROW_BYTES = String(16 * MiB);
    const { svc, inserted, dest } = service();
    const batches: number[] = [];
    const counted = {
      connect: async () => {
        const client = await pool.connect();
        const query = client.query.bind(client) as (...args: any[]) => any;
        // All arguments pass through: the pool's own query() hands this client a callback.
        (client as any).query = (...args: any[]) => {
          if (typeof args[0] === 'string' && args[0].includes('ctid = ANY')) batches.push(args[1][0].length);
          return query(...args);
        };
        return client;
      },
    };
    const columns = [{ column_name: 'id', data_type: 'integer' }, ...cols.map((c) => ({ column_name: c, data_type: 'text' }))];
    const warnings: string[] = [];
    const n = await svc.copyTableDataFromDirectPostgres(counted, dest, 'sec65_wide', columns, (m: string) => warnings.push(m));
    expect(n).toBe(4);
    expect(inserted.sort()).toEqual([1, 2, 3, 4]);
    // 6 MB rows under a 16 MB cap: two per read.
    expect(batches).toEqual([2, 2]);
    expect(warnings).toEqual(['Table "sec65_wide": 1 row(s) larger than 16 MB were not copied.']);
  }, 120_000);

  it('a sync measures the new rows before reading them: batches under the cap, the oversized row left out', async () => {
    // The destination is a second database on the same server, holding an older row so the sync reads by timestamp.
    const cols = Array.from({ length: 12 }, (_, i) => `c${i + 1}`);
    const ddl = `create table if not exists public.sec65_sync (id int primary key, updated_at timestamptz, ${cols.map((c) => `${c} text`).join(', ')})`;
    const exists = await pool.query(`select 1 from pg_database where datname = 'sec65_dest'`);
    if (!exists.rowCount) await pool.query(`create database sec65_dest`);
    const destUrl = new URL(url!);
    destUrl.pathname = '/sec65_dest';
    const destPool = new Pool({ connectionString: destUrl.toString(), max: 2 });
    try {
      for (const p of [pool, destPool]) {
        await p.query(ddl);
        await p.query(`delete from public.sec65_sync`);
      }
      await destPool.query(`insert into public.sec65_sync (id, updated_at) values (0, '2000-01-01')`);
      await pool.query(`insert into public.sec65_sync (id, updated_at) values (0, '2000-01-01')`);
      await pool.query(
        `insert into public.sec65_sync select g, now(), ${cols
          .map(() => `repeat('x', (case when g = 5 then 4 * 1024 * 1024 else 512 * 1024 end))`)
          .join(', ')} from generate_series(1, 5) g`,
      );
      process.env.MIGRATION_SOURCE_MAX_ROW_BYTES = String(16 * MiB);
      const { svc } = service();
      const batches: number[] = [];
      const counted = {
        query: pool.query.bind(pool),
        connect: async () => {
          const client = await pool.connect();
          const query = client.query.bind(client) as (...args: any[]) => any;
          // All arguments pass through: the pool's own query() hands this client a callback.
          (client as any).query = (...args: any[]) => {
            if (typeof args[0] === 'string' && args[0].includes('ctid = ANY')) batches.push(args[1][0].length);
            return query(...args);
          };
          return client;
        },
      };
      const res = await svc.syncTable(counted, destPool, 'sec65_sync');
      expect(res).toEqual({ copied: 4, sourceRows: 6, destinationRows: 1, skippedRows: 1 });
      expect(batches).toEqual([2, 2]);
      const { rows } = await destPool.query(`select id, length(c12) as n from public.sec65_sync order by id`);
      expect(rows.map((r) => r.id)).toEqual([0, 1, 2, 3, 4]);
      expect(rows[1].n).toBe(512 * 1024);
    } finally {
      await destPool.end();
    }
  }, 120_000);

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
