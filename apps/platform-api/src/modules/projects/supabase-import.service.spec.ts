// The import service reaches an ESM-only Keycloak client through two of its
// imports, which Jest cannot load. Only their identity matters here.
jest.mock('./projects.service', () => ({ ProjectsService: class {} }));
jest.mock('../auth/keycloak-admin.service', () => ({ KeycloakAdminService: class {} }));
jest.mock('pg', () => ({ Pool: jest.fn(), Client: class {} }));
// The in-process schema dump is its own unit (pg-dump-child.spec.ts); here only its result matters.
// The image's clients as pg-dump-binaries finds them: 16 on PATH (the default), 17 beside it.
jest.mock('../source-migration/schema/pg-dump-child', () => ({
  ...jest.requireActual('../source-migration/schema/pg-dump-child'),
  dumpSchemaWithChild: jest.fn(),
  localPgDumpMajor: jest.fn(async (bin?: string) => (bin === '/usr/libexec/postgresql17/pg_dump' ? 17 : 16)),
}));
process.env.MIGRATION_PG_DUMP_BINS = 'pg_dump,/usr/libexec/postgresql17/pg_dump';
// The source URLs in these tests are made up; the real guard resolves names (it has its own tests).
jest.mock('../flows/flow-url-guard', () => ({
  resolveSafeUrl: jest.fn(async () => ({ address: '203.0.113.10', family: 4 })),
  pinnedLookup: jest.fn(() => () => undefined),
}));
// The schema dump drives Docker and the scratch volume; both are stand-ins here.
const mockDocker = {
  pull: jest.fn(),
  modem: { followProgress: jest.fn() },
  createContainer: jest.fn(),
};
jest.mock('dockerode', () => jest.fn(() => mockDocker));
jest.mock('fs/promises', () => ({
  ...jest.requireActual('fs/promises'),
  readFile: jest.fn(),
  writeFile: jest.fn(async () => undefined),
  unlink: jest.fn(async () => undefined),
}));

import { Pool } from 'pg';
import { readFile } from 'fs/promises';
import { dumpSchemaWithChild } from '../source-migration/schema/pg-dump-child';
import { SUPABASE_ROOT_CA_2021 } from '../source-migration/sources/supabase/supabase-source';
import { of } from 'rxjs';
import {
  SupabaseImportService,
  type ImportProgress,
  type TableReconciliation,
} from './supabase-import.service';
import { SupabaseImportKeysService } from './supabase-import-keys.service';
import { JobCancelFlags } from '../source-migration/job/cancel-flags';

/** A service with no live dependencies: the parts under test are self-contained. */
function service() {
  const svc: any = Object.create(SupabaseImportService.prototype);
  svc.logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
  svc.keys = new SupabaseImportKeysService();
  svc.cancelFlags = new JobCancelFlags(() => undefined, svc.logger);
  return svc;
}

/** Redis that counts like the COUNT_HIT script: one counter per key, no expiry needed in a test. */
function fakeRedis(fail = false) {
  const counts = new Map<string, number>();
  const evalFn = jest.fn(async (_script: string, _n: number, key: string) => {
    if (fail) throw new Error('redis down');
    counts.set(key, (counts.get(key) ?? 0) + 1);
    return counts.get(key);
  });
  return { counts, eval: evalFn, getClient: () => ({ eval: evalFn }) };
}

function progressOf(): ImportProgress {
  return {
    database: { tables: 0, rows: 0, failedTables: [] },
    auth: { users: 0, skipped: 0 },
    storage: { buckets: 0, objects: 0 },
    warnings: [],
  };
}

const pk = (type: string, extra: Record<string, unknown> = {}) => ({
  type,
  description: 'Note:\nThis is a Primary Key.<pk/>',
  ...extra,
});

describe('SupabaseImportService.extractColumnsFromOpenApi', () => {
  it('marks the key columns the description names and nothing else', () => {
    const svc = service();
    const columns = svc.extractColumnsFromOpenApi(
      {
        definitions: {
          items: {
            required: ['id'],
            properties: {
              id: pk('string', { format: 'uuid' }),
              name: { type: 'string' },
            },
          },
        },
      },
      'items',
    );
    expect(columns).toEqual([
      expect.objectContaining({ column_name: 'id', data_type: 'uuid', is_primary_key: true }),
      expect.objectContaining({ column_name: 'name', data_type: 'text', is_primary_key: false }),
    ]);
  });
});

describe('SupabaseImportService.createLocalTable', () => {
  function poolWith(behaviour?: (sql: string) => void) {
    const client = {
      query: jest.fn(async (sql: string) => {
        behaviour?.(sql);
        return { rows: [] };
      }),
      release: jest.fn(),
    };
    const pool = { connect: jest.fn(async () => client) };
    const ran = () => client.query.mock.calls.map(([sql]: [string]) => sql);
    return { pool, client, ran };
  }

  const col = (name: string, type: string, extra: Record<string, unknown> = {}) => ({
    column_name: name,
    data_type: type,
    is_nullable: 'YES',
    column_default: null,
    character_maximum_length: null,
    udt_name: type,
    ...extra,
  });

  it('emits the primary key as a table constraint', async () => {
    const svc = service();
    const { pool, ran } = poolWith();
    const result = await svc.createLocalTable(pool, 'items', [
      col('id', 'uuid', { is_primary_key: true }),
      col('name', 'text'),
    ]);
    expect(result).toEqual({ withPrimaryKey: true, primaryKeyColumns: ['id'], error: undefined });
    expect(ran()).toEqual([
      'DROP TABLE IF EXISTS "items" CASCADE',
      'CREATE TABLE "items" (\n  "id" uuid,\n  "name" text,\n  PRIMARY KEY ("id")\n)',
    ]);
  });

  it('keeps a composite key in column order', async () => {
    const svc = service();
    const { pool, ran } = poolWith();
    await svc.createLocalTable(pool, 'memberships', [
      col('tenant_id', 'uuid', { is_primary_key: true }),
      col('user_id', 'uuid', { is_primary_key: true }),
      col('role', 'text'),
    ]);
    expect(ran()[1]).toContain('PRIMARY KEY ("tenant_id", "user_id")');
  });

  it('builds a table with no key exactly as before', async () => {
    const svc = service();
    const { pool, ran } = poolWith();
    const result = await svc.createLocalTable(pool, 'log_lines', [col('id', 'uuid'), col('message', 'text')]);
    expect(result.withPrimaryKey).toBe(false);
    expect(ran()[1]).toBe('CREATE TABLE "log_lines" (\n  "id" uuid,\n  "message" text\n)');
  });

  it('creates the sequence a serial default names, then hands it to the column', async () => {
    const svc = service();
    const { pool, ran } = poolWith();
    await svc.createLocalTable(pool, 'items', [
      col('id', 'bigint', { is_primary_key: true, column_default: "nextval('items_id_seq'::regclass)" }),
    ]);
    expect(ran()).toEqual([
      'DROP TABLE IF EXISTS "items" CASCADE',
      'CREATE SEQUENCE IF NOT EXISTS "public"."items_id_seq"',
      'CREATE TABLE "items" (\n  "id" bigint DEFAULT nextval(\'"public"."items_id_seq"\'::regclass),\n  PRIMARY KEY ("id")\n)',
      'ALTER SEQUENCE "public"."items_id_seq" OWNED BY "items"."id"',
    ]);
  });

  it('drops a serial default it cannot name safely instead of failing the table', async () => {
    const svc = service();
    const { pool, ran } = poolWith();
    await svc.createLocalTable(pool, 'items', [
      col('id', 'bigint', { column_default: "nextval('x; drop table y'::regclass)" }),
    ]);
    expect(ran().some((sql) => /CREATE SEQUENCE/.test(sql))).toBe(false);
    expect(ran()[1]).toBe('CREATE TABLE "items" (\n  "id" bigint\n)');
  });

  it('keeps the other safe defaults', async () => {
    const svc = service();
    const { pool, ran } = poolWith();
    await svc.createLocalTable(pool, 'items', [
      col('id', 'uuid', { column_default: 'gen_random_uuid()' }),
      col('created_at', 'timestamptz', { column_default: 'now()' }),
    ]);
    expect(ran()[1]).toBe(
      'CREATE TABLE "items" (\n  "id" uuid DEFAULT gen_random_uuid(),\n  "created_at" timestamptz DEFAULT now()\n)',
    );
  });

  it('falls back to a keyless table when the keyed statement is refused, and says so', async () => {
    const svc = service();
    const { pool, ran } = poolWith((sql) => {
      if (/PRIMARY KEY/.test(sql)) throw new Error('could not create unique index');
    });
    const result = await svc.createLocalTable(pool, 'items', [col('id', 'uuid', { is_primary_key: true })]);
    expect(result).toEqual({
      withPrimaryKey: false,
      primaryKeyColumns: ['id'],
      error: 'could not create unique index',
    });
    expect(ran()[2]).toBe('CREATE TABLE "items" (\n  "id" uuid\n)');
  });

  it('still fails outright when a keyless table cannot be created', async () => {
    const svc = service();
    const { pool } = poolWith((sql) => {
      if (/CREATE TABLE/.test(sql)) throw new Error('type does not exist');
    });
    await expect(svc.createLocalTable(pool, 'items', [col('id', 'weird')])).rejects.toThrow(
      'type does not exist',
    );
  });
});

describe('SupabaseImportService.countSourceRows', () => {
  const restReturning = (answers: Array<{ count?: number | null; error?: { message: string } | null }>) => {
    const select = jest.fn();
    for (const a of answers) select.mockResolvedValueOnce({ count: a.count ?? null, error: a.error ?? null });
    return { client: { from: jest.fn(() => ({ select })) }, select };
  };

  it('counts over the direct connection when there is one', async () => {
    const svc = service();
    const sourcePool = { query: jest.fn(async (_sql: string) => ({ rows: [{ n: '42' }] })) };
    const result = await svc.countSourceRows(sourcePool, null, 'items');
    expect(result).toEqual({ rows: 42, method: 'direct' });
    expect(sourcePool.query.mock.calls[0][0]).toBe('select count(*) as n from "public"."items"');
  });

  it('asks the API for an exact count with a HEAD request otherwise', async () => {
    const svc = service();
    const { client, select } = restReturning([{ count: 7 }]);
    const result = await svc.countSourceRows(null, client, 'items');
    expect(result).toEqual({ rows: 7, method: 'rest' });
    expect(select).toHaveBeenCalledWith('*', { count: 'exact', head: true });
  });

  it("takes the planner's estimate, labelled, when the exact count fails", async () => {
    const svc = service();
    const { client, select } = restReturning([
      { error: { message: 'canceling statement due to statement timeout' } },
      { count: 120000 },
    ]);
    const result = await svc.countSourceRows(null, client, 'items');
    expect(result).toEqual({ rows: 120000, method: 'rest-planned' });
    expect(select).toHaveBeenLastCalledWith('*', { count: 'planned', head: true });
  });

  it('reports the source as uncountable rather than failing', async () => {
    const svc = service();
    const { client } = restReturning([{ error: { message: 'nope' } }, { error: { message: 'nope' } }]);
    await expect(svc.countSourceRows(null, client, 'items')).resolves.toEqual({
      rows: null,
      method: 'unavailable',
    });
    await expect(svc.countSourceRows(null, null, 'items')).resolves.toEqual({
      rows: null,
      method: 'unavailable',
    });
  });

  it('falls through to the API when the direct count fails', async () => {
    const svc = service();
    const sourcePool = { query: jest.fn(async () => { throw new Error('permission denied'); }) };
    const { client } = restReturning([{ count: 3 }]);
    await expect(svc.countSourceRows(sourcePool, client, 'items')).resolves.toEqual({
      rows: 3,
      method: 'rest',
    });
  });

  it('gives up on a count that never answers once the ceiling passes', async () => {
    jest.useFakeTimers();
    try {
      const svc = service();
      const sourcePool = { query: jest.fn(() => new Promise(() => undefined)) };
      const pending = svc.countSourceRows(sourcePool, null, 'items');
      await jest.advanceTimersByTimeAsync(15_001);
      await expect(pending).resolves.toEqual({ rows: null, method: 'unavailable' });
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('SupabaseImportService.reconcileTables', () => {
  const entry = (patch: Partial<TableReconciliation>): TableReconciliation => ({
    table: 't',
    sourceRows: null,
    importedRows: 0,
    destinationRows: null,
    rowCountMismatch: false,
    sourceCountMethod: 'unavailable',
    primaryKey: 'unknown',
    ...patch,
  });

  it('fills destination counts and flags the tables that differ', () => {
    const svc = service();
    const progress = progressOf();
    progress.tables = [
      entry({ table: 'items', sourceRows: 1200, importedRows: 1150, sourceCountMethod: 'direct' }),
      entry({ table: 'users', sourceRows: 10, importedRows: 10, sourceCountMethod: 'direct' }),
    ];
    svc.reconcileTables(progress, new Map([['items', 1150], ['users', 10]]), new Set(['items', 'users']));
    expect(progress.tables[0]).toMatchObject({ destinationRows: 1150, rowCountMismatch: true, primaryKey: 'present' });
    expect(progress.tables[1]).toMatchObject({ destinationRows: 10, rowCountMismatch: false });
    expect(progress.warnings).toEqual([
      'Reconciliation: "items" has 1200 row(s) at the source and 1150 here (50 missing).',
    ]);
  });

  it('calls more rows here than at the source "extra"', () => {
    const svc = service();
    const progress = progressOf();
    progress.tables = [entry({ table: 'items', sourceRows: 5, sourceCountMethod: 'rest' })];
    svc.reconcileTables(progress, new Map([['items', 8]]), new Set(['items']));
    expect(progress.warnings[0]).toMatch(/\(3 extra\)/);
  });

  it('never flags a table whose source could not be counted or was only estimated', () => {
    const svc = service();
    const progress = progressOf();
    progress.tables = [
      entry({ table: 'a', sourceRows: null }),
      entry({ table: 'b', sourceRows: 999, sourceCountMethod: 'rest-planned' }),
    ];
    svc.reconcileTables(progress, new Map([['a', 4], ['b', 1000]]), new Set(['a', 'b']));
    expect(progress.tables.map((t) => t.rowCountMismatch)).toEqual([false, false]);
    expect(progress.warnings).toEqual([]);
  });

  it('adds a line for a destination table the run never touched', () => {
    const svc = service();
    const progress = progressOf();
    progress.tables = [];
    svc.reconcileTables(progress, new Map([['orphan', 3]]), new Set());
    expect(progress.tables).toEqual([
      expect.objectContaining({ table: 'orphan', destinationRows: 3, importedRows: 0, primaryKey: 'missing' }),
    ]);
  });

  it('settles the key state from the catalogue but keeps a repaired key as "added"', () => {
    const svc = service();
    const progress = progressOf();
    progress.tables = [
      entry({ table: 'fixed', primaryKey: 'added' }),
      entry({ table: 'keyed' }),
      entry({ table: 'bare' }),
    ];
    svc.reconcileTables(progress, new Map([['fixed', 1], ['keyed', 1], ['bare', 1]]), new Set(['keyed', 'fixed']));
    expect(progress.tables.map((t) => t.primaryKey)).toEqual(['added', 'present', 'missing']);
    expect(progress.warnings).toEqual([
      expect.stringMatching(/1 table\(s\) have no primary key.*: bare\. Use "Add missing primary keys" to repair\./),
    ]);
  });

  it('leaves the key state unknown when the catalogue could not be read', () => {
    const svc = service();
    const progress = progressOf();
    progress.tables = [entry({ table: 'a' })];
    svc.reconcileTables(progress, new Map([['a', 1]]), null);
    expect(progress.tables[0].primaryKey).toBe('unknown');
    expect(progress.warnings).toEqual([]);
  });

  it('caps the mismatch lines at ten and counts the rest', () => {
    const svc = service();
    const progress = progressOf();
    progress.tables = Array.from({ length: 12 }, (_, i) =>
      entry({ table: `t${i}`, sourceRows: 10, sourceCountMethod: 'direct' }),
    );
    svc.reconcileTables(progress, new Map(progress.tables.map((t) => [t.table, 9])), new Set(progress.tables.map((t) => t.table)));
    expect(progress.warnings).toHaveLength(11);
    expect(progress.warnings[10]).toBe('Reconciliation: 2 more table(s) differ from the source.');
  });
});

describe('SupabaseImportService.runSyncImport', () => {
  const project = {
    supabaseDatabasePassword: 'pw',
    dbHost: 'h',
    dbPort: 5432,
    dbUser: 'u',
    dbPassword: 'p',
    dbName: 'db',
  };
  const headers = { apikey: 'k', Authorization: 'Bearer k' };

  function syncing(opts: { tables: string[]; perTable: Record<string, { copied: number; sourceRows: number; destinationRows: number }> }) {
    const svc = service();
    const repairClient = { query: jest.fn(), release: jest.fn() };
    const destination = { query: jest.fn(), end: jest.fn(async () => undefined), connect: jest.fn(async () => repairClient) };
    (Pool as unknown as jest.Mock).mockImplementation(() => destination);
    const sourcePool = { query: jest.fn(), end: jest.fn(async () => undefined) };

    svc.resolveSupabaseProjectRef = jest.fn(() => 'ref');
    svc.openSupabaseSourcePool = jest.fn(async () => sourcePool);
    svc.connectPoolWithRetry = jest.fn(async () => undefined);
    svc.tablesInDependencyOrder = jest.fn(async () => opts.tables);
    svc.syncTable = jest.fn(async (_s: unknown, _d: unknown, name: string) => opts.perTable[name]);
    svc.keys.keysFromSourceCatalog = jest.fn(async () => new Map([['bare', ['id']]]));
    svc.keys.repairPrimaryKeys = jest.fn(async () => ({
      dryRun: false, examined: 1, added: 1, wouldAdd: 0, skipped: 0, failed: 0, pending: 0,
      results: [{ table: 'bare', columns: ['id'], status: 'added' }],
    }));
    return { svc, destination, sourcePool, repairClient };
  }

  it('records what each table held on both sides and never repairs keys unasked', async () => {
    const { svc } = syncing({
      tables: ['users', 'items'],
      perTable: {
        users: { copied: 0, sourceRows: 10, destinationRows: 10 },
        items: { copied: 5, sourceRows: 15, destinationRows: 10 },
      },
    });
    const progress = progressOf();
    await svc.runSyncImport('https://x.supabase.co', headers, project, progress, 'job');

    expect(svc.keys.repairPrimaryKeys).not.toHaveBeenCalled();
    expect(progress.database.rows).toBe(5);
    expect(progress.tables).toEqual([
      expect.objectContaining({ table: 'users', sourceRows: 10, importedRows: 0, destinationRows: 10, sourceCountMethod: 'direct' }),
      expect.objectContaining({ table: 'items', sourceRows: 15, importedRows: 5, destinationRows: 15, sourceCountMethod: 'direct' }),
    ]);
  });

  it('lists the rows a sync left at the source for their size in the import warnings', async () => {
    const { svc } = syncing({
      tables: ['items'],
      perTable: { items: { copied: 3, sourceRows: 5, destinationRows: 0, skippedRows: 2 } as any },
    });
    const progress = progressOf();
    await svc.runSyncImport('https://x.supabase.co', headers, project, progress, 'job');
    expect(progress.warnings).toContain('Table "items": 2 row(s) larger than 256 MB were not copied.');
  });

  it('repairs keys first when asked, and marks the repaired table', async () => {
    const { svc, repairClient } = syncing({
      tables: ['bare'],
      perTable: { bare: { copied: 2, sourceRows: 4, destinationRows: 2 } },
    });
    const progress = progressOf();
    const order: string[] = [];
    svc.keys.repairPrimaryKeys.mockImplementation(async () => {
      order.push('repair');
      return {
        dryRun: false, examined: 1, added: 1, wouldAdd: 0, skipped: 0, failed: 0, pending: 0,
        results: [{ table: 'bare', columns: ['id'], status: 'added' }],
      };
    });
    svc.syncTable.mockImplementation(async () => {
      order.push('sync');
      return { copied: 2, sourceRows: 4, destinationRows: 2 };
    });

    await svc.runSyncImport('https://x.supabase.co', headers, project, progress, 'job', undefined, {
      repairKeys: true,
    });

    expect(order).toEqual(['repair', 'sync']);
    expect(svc.keys.repairPrimaryKeys).toHaveBeenCalledWith(repairClient, expect.any(Map), { budgetMs: 600_000 });
    expect(repairClient.release).toHaveBeenCalledTimes(1);
    expect(progress.tables?.[0]).toMatchObject({ table: 'bare', primaryKey: 'added', importedRows: 2 });
  });

  it('turns a refused repair into a warning and still compares the rest', async () => {
    const { svc } = syncing({
      tables: ['bare'],
      perTable: { bare: { copied: 0, sourceRows: 1, destinationRows: 1 } },
    });
    svc.keys.repairPrimaryKeys.mockResolvedValue({
      dryRun: false, examined: 1, added: 0, wouldAdd: 0, skipped: 1, failed: 0, pending: 0,
      results: [{ table: 'bare', columns: ['id'], status: 'not_unique', duplicateGroups: 2, nullRows: 0 }],
    });
    const progress = progressOf();
    await svc.runSyncImport('https://x.supabase.co', headers, project, progress, 'job', undefined, {
      repairKeys: true,
    });
    expect(progress.warnings).toEqual([
      expect.stringMatching(/Table "bare": primary key not added — rows are not unique on \(id\): 2 duplicate value group\(s\)\./),
    ]);
    expect(svc.syncTable).toHaveBeenCalledTimes(1);
  });

  it('keeps a line, with the reason, for a table that could not be compared', async () => {
    const { svc } = syncing({ tables: ['odd'], perTable: {} });
    svc.syncTable.mockRejectedValue(new Error('no primary key, so new rows cannot be told from existing ones'));
    const progress = progressOf();
    await svc.runSyncImport('https://x.supabase.co', headers, project, progress, 'job');
    expect(progress.tables).toEqual([
      expect.objectContaining({ table: 'odd', importedRows: 0, note: expect.stringMatching(/no primary key/) }),
    ]);
    expect(progress.warnings[0]).toMatch(/could not be synced/);
  });
});

describe('SupabaseImportService.openSupabaseSourceRoute', () => {
  const REF = 'abcdefghijklmnopqrst';
  const PASSWORD = 'hunter2-secret';
  const CANDIDATES = (SupabaseImportService as any).SUPABASE_POOLER_REGIONS.length * 2;

  const pgError = (code: string, message: string) => Object.assign(new Error(message), { code });

  /** Every pooler candidate answers with what `errFor` says; the direct endpoint fails as `direct` says. */
  function routeService(direct: Error | null, errFor: (host: string) => Error | null) {
    const svc = service();
    svc.sourceConnByRef = new Map();
    svc.connectPoolWithRetry = jest.fn(async () => {
      if (direct) throw direct;
    });
    (Pool as unknown as jest.Mock).mockImplementation((opts: any) => ({
      connect: jest.fn(async () => {
        const err = errFor(opts.host);
        if (err) throw err;
        return { release: jest.fn() };
      }),
      end: jest.fn(async () => undefined),
    }));
    return svc;
  }

  afterEach(() => (Pool as unknown as jest.Mock).mockReset());

  it('names the one region that rejected the password over the many that never heard of the tenant', async () => {
    const svc = routeService(
      Object.assign(new Error('connect ENETUNREACH 2a05:d012::1:5432'), { code: 'ENETUNREACH' }),
      (host) =>
        host.includes('eu-central-1')
          ? pgError('28P01', `password authentication failed for user "postgres.${REF}"`)
          : pgError('XX000', 'Tenant or user not found'),
    );
    const route = await svc.openSupabaseSourceRoute(REF, PASSWORD);

    expect(route.pool).toBeNull();
    expect(route.failure).toEqual({
      // The round stops at the first rejection, so the second eu-central-1 host is not counted.
      summary: `direct: ENETUNREACH connect ENETUNREACH 2a05:d012::1:5432; pooler: 28P01 password authentication failed, 1 of ${CANDIDATES} candidates`,
      passwordRejected: true,
    });
    const line = SupabaseImportService.unreachableSourceWarning(route.failure);
    expect(line).toBe(
      `Could not reach the source database directly (direct: ENETUNREACH connect ENETUNREACH 2a05:d012::1:5432; pooler: 28P01 password authentication failed, 1 of ${CANDIDATES} candidates). Tables protected by RLS may have imported empty; passwords were not carried. The database password was rejected — check Supabase → Settings → Database.`,
    );
    expect(line).not.toContain(PASSWORD);
  });

  it('reports the commonest pooler failure when nothing points at the password', async () => {
    const svc = routeService(
      new Error(`Connection to "supabase-direct-${REF}" timed out after 20s`),
      () => pgError('ETIMEDOUT', `connect ETIMEDOUT with password ${PASSWORD}`),
    );
    const route = await svc.openSupabaseSourceRoute(REF, PASSWORD);

    expect(route.pool).toBeNull();
    expect(route.failure?.passwordRejected).toBe(false);
    expect(route.failure?.summary).toBe(
      `direct: Connection to "supabase-direct-${REF}" timed out after 20s; pooler: ETIMEDOUT connect ETIMEDOUT with password ***, ${CANDIDATES} of ${CANDIDATES} candidates`,
    );
    expect(SupabaseImportService.unreachableSourceWarning(route.failure)).not.toMatch(/password was rejected/);
  });

  it('a pooler region that accepts the credentials is the route, and is remembered', async () => {
    const svc = routeService(
      Object.assign(new Error('connect ENETUNREACH'), { code: 'ENETUNREACH' }),
      (host) => (host === 'aws-0-eu-central-1.pooler.supabase.com' ? null : pgError('XX000', 'Tenant or user not found')),
    );
    const route = await svc.openSupabaseSourceRoute(REF, PASSWORD);

    expect(route.failure).toBeNull();
    expect(route.pool).not.toBeNull();
    expect(svc.sourceConnByRef.get(REF)).toEqual({
      host: 'aws-0-eu-central-1.pooler.supabase.com',
      user: `postgres.${REF}`,
    });
  });

  it('builds every source pool with verified TLS and the checked-address client, never rejectUnauthorized: false', async () => {
    const seen: any[] = [];
    const svc = routeService(
      Object.assign(new Error('connect ENETUNREACH'), { code: 'ENETUNREACH' }),
      () => pgError('XX000', 'Tenant or user not found'),
    );
    const impl = (Pool as unknown as jest.Mock).getMockImplementation()!;
    (Pool as unknown as jest.Mock).mockImplementation((opts: any) => {
      seen.push(opts);
      return impl(opts);
    });
    await svc.openSupabaseSourceRoute(REF, PASSWORD);

    expect(seen).toHaveLength(1 + CANDIDATES);
    for (const opts of seen) {
      expect(opts.ssl.rejectUnauthorized).toBe(true);
      expect(opts.ssl.servername).toBe(opts.host);
      expect(opts.ssl.ca).toContain(SUPABASE_ROOT_CA_2021);
      expect(typeof opts.ssl.checkServerIdentity).toBe('function');
      expect(typeof opts.Client).toBe('function');
    }
    expect(seen[0].host).toBe(`db.${REF}.supabase.co`);
  });

  it('MIGRATION_SAFE_DIAL=off restores the earlier route (name dialled, certificate unchecked)', async () => {
    const saved = process.env.MIGRATION_SAFE_DIAL;
    process.env.MIGRATION_SAFE_DIAL = 'off';
    try {
      const seen: any[] = [];
      const svc = routeService(null, () => null);
      const impl = (Pool as unknown as jest.Mock).getMockImplementation()!;
      (Pool as unknown as jest.Mock).mockImplementation((opts: any) => {
        seen.push(opts);
        return impl(opts);
      });
      await svc.openSupabaseSourceRoute(REF, PASSWORD);
      expect(seen[0]).toMatchObject({ host: `db.${REF}.supabase.co`, ssl: { rejectUnauthorized: false } });
      expect(seen[0].Client).toBeUndefined();
    } finally {
      if (saved === undefined) delete process.env.MIGRATION_SAFE_DIAL;
      else process.env.MIGRATION_SAFE_DIAL = saved;
    }
  });

  it('describes an error by its code first, and never with the password', () => {
    const describe = (err: unknown) => SupabaseImportService.describeConnectionError(err, PASSWORD);
    expect(describe(pgError('28P01', 'password authentication failed'))).toBe('28P01 password authentication failed');
    expect(describe(pgError('XX000', 'Tenant or user not found'))).toBe('tenant or user not found');
    expect(describe(pgError('ENOTFOUND', `getaddrinfo ENOTFOUND db.${REF}.supabase.co`))).toBe(
      `ENOTFOUND getaddrinfo ENOTFOUND db.${REF}.supabase.co`,
    );
    expect(describe(new Error(`bad ${PASSWORD} here`))).toBe('bad *** here');
    expect(describe(new Error('x'.repeat(200)))).toHaveLength(120);
  });
});

describe('SupabaseImportService.dumpSourceSchema', () => {
  const REF = 'abcdefghijklmnopqrst';
  const PASSWORD = 'hunter2-secret';

  function dumpService(o: { route?: boolean } = {}) {
    const svc = service();
    svc.sourceConnByRef = new Map(
      o.route === false ? [] : [[REF, { host: `db.${REF}.supabase.co`, user: 'postgres' }]],
    );
    // The names are made up; the dialer has its own tests. It answers with one checked address.
    svc.dialer = {
      check: jest.fn(async (host: string, port: number) => ({ host, address: '2a05:d014::10', family: 6, port })),
    };
    return svc;
  }

  const savedChild = process.env.MIGRATION_PGDUMP_CHILD;
  const savedDial = process.env.MIGRATION_SAFE_DIAL;
  afterEach(() => {
    process.env.MIGRATION_PGDUMP_CHILD = savedChild;
    process.env.MIGRATION_SAFE_DIAL = savedDial;
    if (savedChild === undefined) delete process.env.MIGRATION_PGDUMP_CHILD;
    if (savedDial === undefined) delete process.env.MIGRATION_SAFE_DIAL;
  });

  /** `docker.pull` succeeds and the container ends with `exit`, having logged `logs`. */
  function containerThat(exit: number, logs = '') {
    mockDocker.pull.mockImplementation((_image: string, cb: any) => cb(null, {}));
    mockDocker.modem.followProgress.mockImplementation((_s: any, cb: any) => cb(null));
    const container = {
      start: jest.fn(async () => undefined),
      wait: jest.fn(async () => ({ StatusCode: exit })),
      logs: jest.fn(async () => Buffer.from(logs)),
      remove: jest.fn(async () => undefined),
    };
    mockDocker.createContainer.mockResolvedValue(container);
    return container;
  }

  beforeEach(() => {
    mockDocker.pull.mockReset();
    mockDocker.modem.followProgress.mockReset();
    mockDocker.createContainer.mockReset();
    (readFile as jest.Mock).mockReset();
    (dumpSchemaWithChild as jest.Mock).mockReset();
    // The container route, unless a test turns the in-process one on.
    process.env.MIGRATION_PGDUMP_CHILD = 'off';
  });

  it('runs pg_dump in this process first, pinned to the checked address', async () => {
    process.env.MIGRATION_PGDUMP_CHILD = 'on';
    (dumpSchemaWithChild as jest.Mock).mockResolvedValue({ sql: '\\restrict x\nCREATE TABLE public.items ();' });
    const svc = dumpService();
    await expect(svc.dumpSourceSchema(REF, PASSWORD, 15)).resolves.toEqual({ sql: 'CREATE TABLE public.items ();' });
    const [target, opts] = (dumpSchemaWithChild as jest.Mock).mock.calls[0];
    expect(target).toEqual({ host: `db.${REF}.supabase.co`, address: '2a05:d014::10', family: 6, port: 5432, user: 'postgres', database: 'postgres' });
    expect(opts).toMatchObject({ password: PASSWORD, sourceMajor: 15, tls: { ca: [SUPABASE_ROOT_CA_2021] } });
    expect(opts.tls.trustCertificate).toBeUndefined();
    expect(mockDocker.createContainer).not.toHaveBeenCalled();
  });

  it.each([12, 15, 16])('a PostgreSQL %i source (not newer than the default pg_dump 16) runs exactly the binary and arguments it always did', async (major) => {
    process.env.MIGRATION_PGDUMP_CHILD = 'on';
    (dumpSchemaWithChild as jest.Mock).mockResolvedValue({ sql: 'CREATE TABLE public.items ();' });
    await dumpService().dumpSourceSchema(REF, PASSWORD, major);
    const [, opts] = (dumpSchemaWithChild as jest.Mock).mock.calls[0];
    // No bin (pg_dump on PATH) and no clientMajor (its own --version probe): the options as before this change.
    expect(Object.keys(opts).sort()).toEqual(['excludeTables', 'password', 'sourceMajor', 'tls']);
    expect(opts).toEqual({ password: PASSWORD, sourceMajor: major, excludeTables: [], tls: { ca: [SUPABASE_ROOT_CA_2021] } });
  });

  it('a PostgreSQL 17 source (newer than the default) is read in this process with the installed pg_dump 17', async () => {
    process.env.MIGRATION_PGDUMP_CHILD = 'on';
    (dumpSchemaWithChild as jest.Mock).mockResolvedValue({ sql: 'CREATE TABLE public.items ();' });
    await expect(dumpService().dumpSourceSchema(REF, PASSWORD, 17)).resolves.toEqual({ sql: 'CREATE TABLE public.items ();' });
    const [, opts] = (dumpSchemaWithChild as jest.Mock).mock.calls[0];
    expect(opts).toMatchObject({ password: PASSWORD, sourceMajor: 17, excludeTables: [], bin: '/usr/libexec/postgresql17/pg_dump' });
    await expect(opts.clientMajor()).resolves.toBe(17);
    expect(mockDocker.createContainer).not.toHaveBeenCalled();
  });

  it('a source newer than every installed pg_dump goes the way it always did (default client, then the container route)', async () => {
    process.env.MIGRATION_PGDUMP_CHILD = 'on';
    (dumpSchemaWithChild as jest.Mock).mockResolvedValue({ sql: null, reason: 'the source runs PostgreSQL 18, newer than the pg_dump 16 available here' });
    mockDocker.pull.mockImplementation((_image: string, cb: any) =>
      cb(Object.assign(new Error('connect ENOENT /nonexistent/docker.sock'), { code: 'ENOENT' })),
    );
    await expect(dumpService().dumpSourceSchema(REF, PASSWORD, 18)).resolves.toEqual({
      sql: null,
      reason: 'the source runs PostgreSQL 18, newer than the pg_dump 16 available here; then pulling postgres:18-alpine failed: connect ENOENT /nonexistent/docker.sock',
    });
    const [, opts] = (dumpSchemaWithChild as jest.Mock).mock.calls[0];
    expect(Object.keys(opts).sort()).toEqual(['excludeTables', 'password', 'sourceMajor', 'tls']);
  });

  it('falls back to the container when the in-process dump cannot run, and names both reasons', async () => {
    process.env.MIGRATION_PGDUMP_CHILD = 'on';
    (dumpSchemaWithChild as jest.Mock).mockResolvedValue({ sql: null, reason: 'the source runs PostgreSQL 17, newer than the pg_dump 16 available here' });
    mockDocker.pull.mockImplementation((_image: string, cb: any) =>
      cb(Object.assign(new Error('connect ENOENT /nonexistent/docker.sock'), { code: 'ENOENT' })),
    );
    await expect(dumpService().dumpSourceSchema(REF, PASSWORD, 17)).resolves.toEqual({
      sql: null,
      reason:
        'the source runs PostgreSQL 17, newer than the pg_dump 16 available here; then pulling postgres:17-alpine failed: connect ENOENT /nonexistent/docker.sock',
    });
  });

  it('pins the container to the checked address and verifies the certificate, password kept off the command line', async () => {
    const container = containerThat(0);
    (readFile as jest.Mock).mockResolvedValue('CREATE TABLE public.items ();');
    await dumpService().dumpSourceSchema(REF, PASSWORD, 17);
    const opts = mockDocker.createContainer.mock.calls[0][0];
    const conninfo: string = opts.Cmd[3];
    expect(conninfo).toContain(`host='db.${REF}.supabase.co'`);
    expect(conninfo).toContain(`hostaddr='2a05:d014::10'`);
    expect(conninfo).toContain(`sslmode='verify-full'`);
    expect(conninfo).toMatch(/sslrootcert='\/pitr-scratch\/roots-[0-9a-f]{8}\.pem'/);
    expect(opts.Cmd.join(' ')).not.toContain(PASSWORD);
    expect(opts.Env).toEqual([`PGPASSWORD=${PASSWORD}`]);
    expect(container.remove).toHaveBeenCalled();
  });

  it('with MIGRATION_SAFE_DIAL=off the container dials the name as before', async () => {
    process.env.MIGRATION_SAFE_DIAL = 'off';
    containerThat(0);
    (readFile as jest.Mock).mockResolvedValue('CREATE TABLE public.items ();');
    const svc = dumpService();
    await svc.dumpSourceSchema(REF, PASSWORD, 17);
    expect(mockDocker.createContainer.mock.calls[0][0].Cmd[3]).toBe(
      `postgresql://postgres@db.${REF}.supabase.co:5432/postgres?sslmode=require`,
    );
    expect(svc.dialer.check).not.toHaveBeenCalled();
  });

  it('returns the schema when pg_dump succeeds', async () => {
    containerThat(0);
    (readFile as jest.Mock).mockResolvedValue('CREATE TABLE public.items ();');
    await expect(dumpService().dumpSourceSchema(REF, PASSWORD, 17)).resolves.toEqual({
      sql: 'CREATE TABLE public.items ();',
    });
  });

  it('says the image could not be pulled, and from where', async () => {
    mockDocker.pull.mockImplementation((_image: string, cb: any) =>
      cb(Object.assign(new Error('connect ENOENT /var/run/docker.sock'), { code: 'ENOENT' })),
    );
    await expect(dumpService().dumpSourceSchema(REF, PASSWORD, 17)).resolves.toEqual({
      sql: null,
      reason: 'pulling postgres:17-alpine failed: connect ENOENT /var/run/docker.sock',
    });
  });

  it('carries the exit code and the last lines of pg_dump, trimmed and without the password', async () => {
    const container = containerThat(
      1,
      `pg_dump: error: connection to server at "db.${REF}.supabase.co" failed: password "${PASSWORD}" rejected\n` +
        'x'.repeat(400),
    );
    const result = await dumpService().dumpSourceSchema(REF, PASSWORD, 17);

    expect(result.sql).toBeNull();
    expect(result.reason).toMatch(/^pg_dump exited 1: pg_dump: error: connection to server at .* password "\*\*\*" rejected x+$/);
    expect(result.reason!.length).toBeLessThanOrEqual('pg_dump exited 1: '.length + 300);
    expect(result.reason).not.toContain(PASSWORD);
    expect(container.remove).toHaveBeenCalledWith({ force: true });
  });

  it('says when the dump file could not be read back from the scratch volume', async () => {
    containerThat(0);
    (readFile as jest.Mock).mockRejectedValue(
      Object.assign(new Error("EACCES: permission denied, open '/pitr-scratch/schema-x.sql'"), { code: 'EACCES' }),
    );
    const result = await dumpService().dumpSourceSchema(REF, PASSWORD, 17);
    expect(result.sql).toBeNull();
    expect(result.reason).toMatch(
      /^reading schema-[0-9a-f]{8}\.sql from the scratch volume failed: EACCES: permission denied/,
    );
  });

  it('says when no route to the source was ever recorded', async () => {
    containerThat(0);
    await expect(dumpService({ route: false }).dumpSourceSchema(REF, PASSWORD, 17)).resolves.toEqual({
      sql: null,
      reason: 'no direct route to the source was recorded',
    });
    expect(mockDocker.createContainer).not.toHaveBeenCalled();
  });

  it('the panel line names the reason and stays under 500 characters', () => {
    const short = SupabaseImportService.schemaNotCopiedWarning('pg_dump exited 1: no pg_hba.conf entry');
    expect(short).toBe(
      'The source schema could not be copied (pg_dump exited 1: no pg_hba.conf entry), so tables were rebuilt from column types alone — without indexes, keys, defaults, triggers or row-level security.',
    );
    const long = SupabaseImportService.schemaNotCopiedWarning('y'.repeat(900));
    expect(long.length).toBeLessThanOrEqual(500);
    expect(long).toMatch(/y+…\), so tables were rebuilt/);
  });
});

describe('SupabaseImportService.applySourceSchema', () => {
  it('hands back the first failures so a schema that applied nothing can say why', async () => {
    const svc = service();
    svc.prepareDestinationForSchema = jest.fn(async () => undefined);
    const client = {
      query: jest.fn(async (sql: string) => {
        throw new Error(`type "vector" does not exist in ${sql.slice(0, 12)}`);
      }),
      release: jest.fn(),
    };
    const pool = { connect: jest.fn(async () => client) };
    const progress = progressOf();

    const result = await svc.applySourceSchema(
      pool,
      'CREATE TABLE a (v vector);\nCREATE TABLE b (v vector);\n',
      progress,
    );

    expect(result).toMatchObject({ applied: 0, failed: 2, deferred: [] });
    expect(result.failures).toHaveLength(2);
    expect(result.failures[0]).toMatch(/^CREATE TABLE a \(v vector\);… — type "vector" does not exist/);
    expect(progress.warnings[0]).toMatch(/^2 schema statement\(s\) could not be applied\. First few: /);
    expect(client.release).toHaveBeenCalled();
  });

  // A re-import over a project that already has the schema: every object exists.
  describe('re-import over an existing schema', () => {
    const DUMP = [
      '\\restrict abc123',
      'SET transaction_timeout = 0;',
      'CREATE SCHEMA public;',
      'CREATE FUNCTION public.f() RETURNS int LANGUAGE sql AS $$ select 1 $$;',
      'CREATE TABLE public.t (id integer);',
      'ALTER TABLE ONLY public.t ADD CONSTRAINT t_pkey PRIMARY KEY (id);',
      'CREATE POLICY p ON public.t FOR SELECT USING (true);',
      '\\unrestrict abc123',
    ].join('\n');

    function run(behaviour: (sql: string) => void) {
      const svc = service();
      svc.prepareDestinationForSchema = jest.fn(async () => undefined);
      const seen: string[] = [];
      const client = {
        query: jest.fn(async (sql: string) => {
          seen.push(sql);
          behaviour(sql);
        }),
        release: jest.fn(),
      };
      const progress = progressOf();
      return { svc, client, seen, progress, pool: { connect: jest.fn(async () => client) } };
    }

    it('counts objects that are already in place as present, not as failures', async () => {
      const { svc, pool, progress } = run((sql) => {
        if (/PRIMARY KEY/.test(sql)) throw Object.assign(new Error('multiple primary keys for table "t" are not allowed'), { code: '42P16' });
        if (/CREATE OR REPLACE FUNCTION/.test(sql)) return; // replaced
        if (/CREATE SCHEMA/.test(sql)) throw Object.assign(new Error('schema "public" already exists'), { code: '42P06' });
        if (/CREATE TABLE/.test(sql)) throw Object.assign(new Error('relation "t" already exists'), { code: '42P07' });
      });

      const result = await svc.applySourceSchema(pool, DUMP, progress);

      expect(result.failed).toBe(0);
      expect(result.failures).toEqual([]);
      expect(progress.warnings).toEqual([]);
    });

    it('never sends the psql meta-commands or the setting this server rejects', async () => {
      const { svc, pool, seen, progress } = run(() => undefined);
      await svc.applySourceSchema(pool, DUMP, progress);
      expect(seen.join('\n')).not.toMatch(/restrict|transaction_timeout/);
      expect(seen.some((s) => s.startsWith('\\'))).toBe(false);
      expect(seen).toContain('CREATE SCHEMA IF NOT EXISTS public;');
      expect(seen.some((s) => /^CREATE OR REPLACE FUNCTION public\.f/.test(s))).toBe(true);
      expect(seen).toContain('DROP POLICY IF EXISTS p ON public.t');
    });

    it('still reports a statement that really fails, as the source wrote it', async () => {
      const { svc, pool, progress } = run((sql) => {
        if (/CREATE TABLE/.test(sql)) throw Object.assign(new Error('type "vector" does not exist'), { code: '42704' });
      });
      const result = await svc.applySourceSchema(pool, 'CREATE TABLE a (v vector);', progress);
      expect(result.failed).toBe(1);
      expect(result.failures[0]).toMatch(/^CREATE TABLE a \(v vector\);… — type "vector" does not exist/);
    });
  });
});

describe('SupabaseImportService.importDatabase — a project that is already serving', () => {
  function run(opts: { publicTables: number; tableExists: boolean }) {
    const svc = service();
    const queries: string[] = [];
    const fakePool = {
      query: jest.fn(async (sql: string) => {
        queries.push(sql);
        if (/count\(\*\)::int as n from information_schema\.tables/.test(sql)) return { rows: [{ n: opts.publicTables }] };
        if (/from information_schema\.tables where table_schema = 'public' and table_type = 'BASE TABLE' and table_name = any/.test(sql)) {
          return { rows: opts.tableExists ? [{ table_name: 'players' }] : [] };
        }
        return { rows: [] };
      }),
      connect: jest.fn(async () => ({ query: jest.fn(async () => ({ rows: [] })), release: jest.fn() })),
      end: jest.fn(async () => undefined),
    };
    (Pool as unknown as jest.Mock).mockImplementation(() => fakePool);

    svc.fetchOpenApiSpec = jest.fn(async () => ({}));
    svc.extractTablesFromOpenApi = jest.fn(() => [{ table_name: 'players' }]);
    svc.connectPoolWithRetry = jest.fn(async () => undefined);
    svc.readLocalTableColumns = jest.fn(async () => [{ column_name: 'id', data_type: 'uuid' }]);
    svc.extractColumnsFromOpenApi = jest.fn(() => [{ column_name: 'id', data_type: 'uuid' }]);
    svc.createLocalTable = jest.fn(async () => ({}));
    svc.copyTableDataFromRest = jest.fn(async () => ({ rowCount: 3, strategyLabel: 'PostgREST' }));
    svc.countSourceRows = jest.fn(async () => ({ rows: 3, method: 'rest' }));
    svc.restClient = jest.fn(() => ({}));
    svc.finalizeSchema = jest.fn(async () => undefined);
    svc.applyDeferredSchema = jest.fn(async () => undefined);
    svc.applySourceSchema = jest.fn(async () => ({ applied: 0, failed: 0, skipped: 0, deferred: [], failures: [] }));

    const progress = progressOf();
    const project = { dbHost: 'h', dbPort: 5432, dbUser: 'u', dbPassword: 'p', dbName: 'd' };
    return { svc, progress, project, queries, go: () => svc.importDatabase('https://x.supabase.co', { apikey: 'k' }, project, progress) };
  }

  it('never recreates a table that is already here, so its policies, views and rows survive', async () => {
    const { svc, progress, go } = run({ publicTables: 40, tableExists: true });
    await go();
    expect(svc.createLocalTable).not.toHaveBeenCalled();
    expect(svc.readLocalTableColumns).toHaveBeenCalledWith(expect.anything(), 'players');
    expect(svc.copyTableDataFromRest).toHaveBeenCalledTimes(1);
    expect(progress.database.failedTables).toEqual([]);
  });

  it('keeps the schema of a project that already has tables, and says so', async () => {
    const { svc, progress, go } = run({ publicTables: 40, tableExists: true });
    await go();
    expect(progress.warnings.join('\n')).toMatch(/already has 40 table\(s\), so its schema was kept/);
  });

  it('on an empty project it still builds the table, as before', async () => {
    const { svc, go } = run({ publicTables: 0, tableExists: false });
    await go();
    expect(svc.createLocalTable).toHaveBeenCalledTimes(1);
  });

  it('treats an unreadable table count as "there may be tables" instead of replacing anything', async () => {
    const svc = service();
    const pool = { query: jest.fn(async () => { throw new Error('connection reset'); }) };
    await expect(svc.countLocalPublicTables(pool)).resolves.toBe(1);
  });
});

describe('SupabaseImportService.copyTableDataFromDirectPostgres', () => {
  const COLUMNS = [
    { column_name: 'id', data_type: 'uuid' },
    { column_name: 'created_at', data_type: 'timestamp with time zone' },
  ] as any;

  function pools(sourceQuery: (sql: string) => Promise<any>) {
    const sourceClient = { query: jest.fn(sourceQuery), release: jest.fn() };
    const sourcePool = { connect: jest.fn(async () => sourceClient) };
    const destClient = { query: jest.fn(async (..._args: any[]) => ({})), release: jest.fn() };
    const destPool = { connect: jest.fn(async () => destClient) };
    return { sourceClient, sourcePool, destClient, destPool };
  }

  it('asks for timestamps as text, so no microseconds are lost to a JavaScript Date', async () => {
    const svc = service();
    // One small row, so the page query runs after the row widths are read.
    const { sourceClient, sourcePool, destPool } = pools(async (sql: string) =>
      sql.startsWith('SELECT tableoid') ? { rows: [{ t: '(0,1)', w: '10' }] } : { rows: [] },
    );
    await svc.copyTableDataFromDirectPostgres(sourcePool, destPool, 'drag_runs', COLUMNS);
    const sql = sourceClient.query.mock.calls.map((c: any[]) => c[0] as string).find((q: string) => q.startsWith('SELECT "id"'))!;
    expect(sql).toContain('"created_at"::text AS "created_at"');
    expect(sql).toContain('SELECT "id", ');
  });

  it('raises a read failure instead of counting the table as empty', async () => {
    const svc = service();
    const { sourcePool, destPool } = pools(async () => {
      throw Object.assign(new Error('permission denied for table drag_runs'), { code: '42501' });
    });
    await expect(svc.copyTableDataFromDirectPostgres(sourcePool, destPool, 'drag_runs', COLUMNS)).rejects.toThrow(
      /reading "drag_runs" from the source failed after 0 row\(s\) were copied \(permission denied/,
    );
  });

  it('releases the source connection even when the read fails', async () => {
    const svc = service();
    const { sourceClient, sourcePool, destPool } = pools(async () => {
      throw Object.assign(new Error('nope'), { code: '42501' });
    });
    await svc.copyTableDataFromDirectPostgres(sourcePool, destPool, 't', COLUMNS).catch(() => undefined);
    expect(sourceClient.release).toHaveBeenCalledTimes(1);
  });

  it('copies the rows it read, with the timestamp text untouched', async () => {
    const svc = service();
    const { sourcePool, destPool, destClient } = pools(async () => ({
      rows: [{ id: 'a1', created_at: '2026-11-17 10:00:00.123456+00' }],
    }));
    const copied = await svc.copyTableDataFromDirectPostgres(sourcePool, destPool, 't', COLUMNS);
    expect(copied).toBe(1);
    const insert = destClient.query.mock.calls.find(([q]) => String(q).startsWith('INSERT'));
    expect(insert![1]).toContain('2026-11-17 10:00:00.123456+00');
  });
});

describe('SupabaseImportService.importAuth', () => {
  const HASH = '$2a$05$CCCCCCCCCCCCCCCCCCCCC.E5YPO9kmyuRGyh0XouQYb4YMJKvyOeW';
  const PROJECT = { id: 'p1', keycloakRealm: 'realm-p1' };
  const sourceUser = (id: string, email: string | null, extra: Record<string, unknown> = {}) => ({
    id,
    email,
    phone: '',
    role: 'authenticated',
    created_at: '2025-01-02T03:04:05Z',
    email_confirmed_at: '2025-01-02T03:05:00Z',
    user_metadata: {},
    ...extra,
  });

  function authService(
    users: unknown[],
    o: {
      hashes?: Map<string, string> | null;
      importRealmUsers?: (realm: string, batch: any[]) => Promise<unknown>;
    } = {},
  ) {
    const svc = service();
    svc.http = { get: jest.fn(() => of({ data: { users } })) };
    svc.keycloak = {
      importRealmUsers: jest.fn(
        o.importRealmUsers ??
          (async (_realm: string, batch: any[]) =>
            batch.map((u) => ({ action: 'ADDED', username: u.username, id: u.id }))),
      ),
    };
    svc.importedPasswords = { stash: jest.fn(async (_p: string, entries: unknown[]) => entries.length) };
    svc.readSourcePasswordHashes = jest.fn().mockResolvedValue(o.hashes === undefined ? null : o.hashes);
    return svc;
  }

  const run = (svc: any, progress: ImportProgress) =>
    svc.importAuth('https://x.supabase.co', {}, PROJECT, progress, 'Shop');

  it('reports the real status and body of a user the identity service refused', async () => {
    const owner = sourceUser('95365bd6-0000-4000-8000-000000000001', 'boostedscout@commitcamp.com');
    const svc = authService([owner], {
      importRealmUsers: async () => {
        throw Object.assign(new Error('Network response was not OK'), {
          response: { status: 400 },
          responseData: { errorMessage: 'Attribute value too long' },
        });
      },
    });
    const progress = progressOf();
    await run(svc, progress);
    expect(progress.auth.skipped).toBe(1);
    expect(progress.warnings.join('\n')).toContain(
      'Auth user "boostedscout@commitcamp.com" was not imported: HTTP 400 — Attribute value too long',
    );
    expect(progress.warnings.join('\n')).not.toContain('Network response was not OK');
  });

  it('retries a user when the identity service is busy, and imports them', async () => {
    let calls = 0;
    const svc = authService([sourceUser('aaaaaaaa-0000-4000-8000-000000000001', 'busy@example.com')], {
      importRealmUsers: async (_realm, batch) => {
        calls++;
        // the first call is the whole batch, the second the single retry, then a 503, then success
        if (calls <= 2) throw Object.assign(new Error('Network response was not OK'), { response: { status: 503 } });
        return batch.map((u) => ({ action: 'ADDED', username: u.username, id: u.id }));
      },
    });
    const progress = progressOf();
    jest.useFakeTimers();
    const done = run(svc, progress);
    await jest.runAllTimersAsync();
    await done;
    jest.useRealTimers();
    expect(progress.auth.users).toBe(1);
    expect(progress.warnings.join('\n')).not.toMatch(/was not imported/);
  });

  it('says so when the source returns no users at all, instead of importing nothing silently', async () => {
    const svc = authService([]);
    const progress = progressOf();
    await run(svc, progress);
    expect(progress.warnings.join('\n')).toMatch(/the source returned no users, so none were imported/);
  });

  it('creates users with their source ids and carries their passwords over', async () => {
    const svc = authService(
      [
        sourceUser('11111111-1111-1111-1111-111111111111', 'Ada@Example.com', {
          user_metadata: { full_name: 'Ada Lovelace' },
        }),
        sourceUser('22222222-2222-2222-2222-222222222222', 'bob@example.com', { email_confirmed_at: null }),
        sourceUser('33333333-3333-3333-3333-333333333333', null),
        sourceUser('44444444-4444-4444-4444-444444444444', 'gone@example.com', { deleted_at: '2025-02-01T00:00:00Z' }),
        sourceUser('55555555-5555-5555-5555-555555555555', 'banned@example.com', { banned_until: '2999-01-01T00:00:00Z' }),
      ],
      { hashes: new Map([['11111111-1111-1111-1111-111111111111', HASH], ['22222222-2222-2222-2222-222222222222', '$argon2id$x']]) },
    );
    const progress = progressOf();
    await run(svc, progress);

    const [realm, batch] = svc.keycloak.importRealmUsers.mock.calls[0];
    expect(realm).toBe('realm-p1');
    expect(batch).toEqual([
      expect.objectContaining({
        id: '11111111-1111-1111-1111-111111111111',
        username: 'ada@example.com',
        email: 'Ada@Example.com',
        firstName: 'Ada',
        lastName: 'Lovelace',
        enabled: true,
        emailVerified: true,
        createdTimestamp: Date.parse('2025-01-02T03:04:05Z'),
      }),
      expect.objectContaining({ id: '22222222-2222-2222-2222-222222222222', emailVerified: false, firstName: 'bob', lastName: 'bob' }),
      expect.objectContaining({ id: '55555555-5555-5555-5555-555555555555', enabled: false }),
    ]);
    expect(progress.auth).toEqual({ users: 3, skipped: 2, passwords: 1 });
    expect(svc.importedPasswords.stash).toHaveBeenCalledWith('p1', [
      { userId: '11111111-1111-1111-1111-111111111111', email: 'Ada@Example.com', hash: HASH },
    ]);
    expect(progress.warnings.join('\n')).toMatch(/1 user\(s\) have a password in a format that cannot be verified/);
    expect(progress.warnings.join('\n')).toMatch(/banned at the source were imported disabled/);
    expect(progress.warnings.join('\n')).not.toMatch(/passwords were not carried over/);
  });

  it('a ban keeps its end date, a ban without an end stays, an ended one is no ban', async () => {
    const svc = authService([
      sourceUser('11111111-1111-1111-1111-111111111111', 'timed@example.com', { banned_until: '2999-01-01T00:00:00Z' }),
      sourceUser('22222222-2222-2222-2222-222222222222', 'forever@example.com', { banned_until: 'infinity' }),
      sourceUser('33333333-3333-3333-3333-333333333333', 'over@example.com', { banned_until: '2020-01-01T00:00:00Z' }),
    ]);
    svc.bans = { schedule: jest.fn(async () => undefined) };
    await run(svc, progressOf());
    const [, batch] = svc.keycloak.importRealmUsers.mock.calls[0];
    expect(batch.map((u: any) => [u.enabled, u.attributes.banned_until])).toEqual([
      [false, ['2999-01-01T00:00:00.000Z']],
      [false, undefined],
      [true, undefined],
    ]);
    expect(svc.bans.schedule.mock.calls).toEqual([['realm-p1', '11111111-1111-1111-1111-111111111111', Date.parse('2999-01-01T00:00:00Z')]]);
  });

  it('without the database password, users still arrive with their ids and the warning says why passwords did not', async () => {
    const svc = authService([sourceUser('11111111-1111-1111-1111-111111111111', 'ada@example.com')]);
    const progress = progressOf();
    await run(svc, progress);
    expect(progress.auth.users).toBe(1);
    expect(svc.importedPasswords.stash).not.toHaveBeenCalled();
    expect(progress.warnings.join('\n')).toMatch(/needs the source database password/);
  });

  it('an address already taken by a different account is reported, and its password is not attached to it', async () => {
    const svc = authService([sourceUser('11111111-1111-1111-1111-111111111111', 'ada@example.com')], {
      hashes: new Map([['11111111-1111-1111-1111-111111111111', HASH]]),
      importRealmUsers: async (_r, batch) =>
        batch.map((u: any) => ({ action: 'SKIPPED', username: u.username, id: 'kc-generated-id' })),
    });
    const progress = progressOf();
    await run(svc, progress);
    expect(progress.auth).toMatchObject({ users: 0, skipped: 1 });
    expect(svc.importedPasswords.stash).not.toHaveBeenCalled();
    expect(progress.warnings.join('\n')).toMatch(/1 user\(s\) already existed in this project under a different id/);
  });

  it('a user re-imported under the same id (a sync) keeps getting their password', async () => {
    const svc = authService([sourceUser('11111111-1111-1111-1111-111111111111', 'ada@example.com')], {
      hashes: new Map([['11111111-1111-1111-1111-111111111111', HASH]]),
      importRealmUsers: async (_r, batch) =>
        batch.map((u: any) => ({ action: 'SKIPPED', username: u.username, id: u.id })),
    });
    const progress = progressOf();
    await run(svc, progress);
    expect(svc.importedPasswords.stash).toHaveBeenCalledTimes(1);
    expect(progress.warnings.join('\n')).not.toMatch(/different id/);
  });

  it('lists users in pages of 100, the ceiling GoTrue accepts, until a short page ends it', async () => {
    const all = Array.from({ length: 250 }, (_, i) =>
      sourceUser(`${String(i).padStart(8, '0')}-0000-0000-0000-000000000000`, `u${i}@example.com`),
    );
    const svc = authService([]);
    svc.http.get = jest.fn((_url: string, o: any) => {
      const { page, per_page } = o.params;
      return of({ data: { users: all.slice((page - 1) * per_page, page * per_page) } });
    });
    const progress = progressOf();
    await run(svc, progress);

    expect(svc.http.get).toHaveBeenCalledTimes(3);
    for (const [, o] of svc.http.get.mock.calls) expect(o.params.per_page).toBe(100);
    expect(svc.http.get.mock.calls.map(([, o]: any[]) => o.params.page)).toEqual([1, 2, 3]);
    expect(progress.auth.users).toBe(250);
    expect(progress.warnings.join('\n')).not.toMatch(/page \d+ failed/);
  });

  it('a first page that fails is the whole import failing', async () => {
    const svc = authService([]);
    svc.http.get = jest.fn(() => {
      throw new Error('Request failed with status code 500');
    });
    await expect(run(svc, progressOf())).rejects.toThrow(
      'Failed to fetch Supabase auth users: Request failed with status code 500',
    );
  });

  it('a later page that fails keeps what came before and says what was lost', async () => {
    const first = Array.from({ length: 100 }, (_, i) =>
      sourceUser(`${String(i).padStart(8, '0')}-0000-0000-0000-000000000000`, `u${i}@example.com`),
    );
    const svc = authService([]);
    svc.http.get = jest.fn((_url: string, o: any) => {
      if (o.params.page === 1) return of({ data: { users: first } });
      throw new Error('Request failed with status code 502');
    });
    const progress = progressOf();
    await run(svc, progress);

    expect(progress.auth.users).toBe(100);
    expect(progress.warnings).toContain(
      'Auth users page 2 failed (Request failed with status code 502), so only the 100 user(s) listed before it were imported. Run a sync to fetch the rest.',
    );
  });

  it('one bad user does not sink the rest of its batch', async () => {
    const svc = authService(
      [
        sourceUser('11111111-1111-1111-1111-111111111111', 'ada@example.com'),
        sourceUser('22222222-2222-2222-2222-222222222222', 'bad@example.com'),
      ],
      {
        importRealmUsers: async (_r, batch) => {
          if (batch.some((u: any) => u.username === 'bad@example.com')) throw new Error('duplicate key');
          return batch.map((u: any) => ({ action: 'ADDED', username: u.username, id: u.id }));
        },
      },
    );
    const progress = progressOf();
    await run(svc, progress);
    expect(svc.keycloak.importRealmUsers).toHaveBeenCalledTimes(3);
    expect(progress.auth).toMatchObject({ users: 1, skipped: 1 });
    expect(progress.warnings).toContain('Auth user "bad@example.com" was not imported: duplicate key');
  });
});

describe('SupabaseImportService.insertSingleRow', () => {
  function fakeClient(generated: string[]) {
    const calls: Array<{ sql: string; values: unknown[] }> = [];
    return {
      calls,
      host: 'h',
      port: 1,
      database: `db_${Math.random()}`,
      query: jest.fn(async (sql: string, values: unknown[]) => {
        calls.push({ sql, values });
        if (sql.includes('pg_attribute')) return { rows: generated.map((name) => ({ name })) };
        return { rows: [] };
      }),
    };
  }

  it('overrides identity columns and leaves generated columns out', async () => {
    const svc = service();
    svc.generatedColumnCache = new Map();
    const client = fakeClient(['search_normalized']);
    await svc.insertSingleRow(
      client,
      'users',
      ['id', 'email', 'search_normalized'],
      { id: 1, email: 'a@b.c', search_normalized: 'x' },
      {},
    );
    const insert = client.calls.find((c) => c.sql.startsWith('INSERT'))!;
    expect(insert.sql).toContain('OVERRIDING SYSTEM VALUE');
    expect(insert.sql).not.toContain('search_normalized');
    expect(insert.values).toEqual([1, 'a@b.c']);
  });

  // #418 (seo_pages, news_articles): "invalid input syntax for type json".
  it('writes jsonb[] elements as JSON text, not "[object Object]"', async () => {
    const svc = service();
    svc.generatedColumnCache = new Map();
    const client = fakeClient([]);
    await svc.insertSingleRow(
      client,
      'seo_pages',
      ['id', 'blocks', 'tags', 'grid'],
      { id: 1, blocks: [{ y: 'q"z' }, [1, 2], 's', null], tags: ['a', 'b,c', null], grid: [[1, 2], [3, 4]] },
      { id: 'integer', blocks: 'jsonb[]', tags: 'text[]', grid: 'integer[]' },
      undefined,
      true,
    );
    const insert = client.calls.find((c) => c.sql.startsWith('INSERT'))!;
    expect(insert.values).toEqual([
      1,
      '{"{\\"y\\":\\"q\\\\\\"z\\"}","[1,2]","\\"s\\"",NULL}',
      '{"a","b,c",NULL}',
      '{{"1","2"},{"3","4"}}',
    ]);
  });

  it('keeps a JSON string a string when the row came from a JSON answer, and passes JSON text through', async () => {
    const svc = service();
    svc.generatedColumnCache = new Map();
    const fromJson = fakeClient([]);
    await svc.insertSingleRow(fromJson, 't', ['a', 'b', 'c'], { a: 'true', b: 'hello', c: { k: 1 } }, { a: 'jsonb', b: 'json', c: 'jsonb' }, undefined, true);
    expect(fromJson.calls.find((c) => c.sql.startsWith('INSERT'))!.values).toEqual(['"true"', '"hello"', '{"k":1}']);

    const fromText = fakeClient([]);
    await svc.insertSingleRow(fromText, 't', ['a', 'b'], { a: '"true"', b: '{"k": 1}' }, { a: 'jsonb', b: 'jsonb' });
    expect(fromText.calls.find((c) => c.sql.startsWith('INSERT'))!.values).toEqual(['"true"', '{"k": 1}']);
  });
});

describe('SupabaseImportService.resolveSupabaseProjectRef', () => {
  const jwt = (payload: Record<string, unknown>) =>
    `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify(payload)).toString('base64')}.sig`;

  it('takes the ref from the project host name', () => {
    expect(service().resolveSupabaseProjectRef('https://abcdefghijklmnopqrst.supabase.co', '')).toBe('abcdefghijklmnopqrst');
  });

  it('never takes the ref from the key on another host (SEC-48)', () => {
    expect(
      service().resolveSupabaseProjectRef('https://api.example.com', jwt({ role: 'service_role', ref: 'abcdefghijklmnopqrst' })),
    ).toBeNull();
  });

  it.each([
    ['a host name', 'x.attacker.example'],
    ['a fragment', 'abcdefghijklmnopqrst#'],
    ['upper case', 'ABCDEFGHIJKLMNOPQRST'],
    ['too short', 'abc'],
    ['too long', 'a'.repeat(64)],
    ['a path', 'abcdefghijklmnop/../x'],
    ['not text', 12345678901234567890],
  ])('refuses a ref in the key payload that is %s', (_what, ref) => {
    const svc = service();
    expect(svc.resolveSupabaseProjectRef('https://api.example.com', jwt({ role: 'service_role', ref }))).toBeNull();
  });

  it('never uses a malformed ref as the project name either', async () => {
    const svc = service();
    svc.http = { get: jest.fn(() => { throw new Error('offline'); }) };
    const name = await svc.fetchProjectName('https://api.example.com', {
      apikey: jwt({ ref: 'evil.example.com' }),
      Authorization: `Bearer ${jwt({ ref: 'evil.example.com' })}`,
    });
    expect(name).not.toBe('evil.example.com');
  });
});

describe('SupabaseImportService — migrating a pick of tables', () => {
  function importing(sourceTables: string[]) {
    const svc = service();
    const fakePool = {
      query: jest.fn(async (sql: string) => {
        if (/count\(\*\)::int as n from information_schema\.tables/.test(sql)) return { rows: [{ n: 0 }] };
        return { rows: [] };
      }),
      connect: jest.fn(async () => ({ query: jest.fn(async () => ({ rows: [] })), release: jest.fn() })),
      end: jest.fn(async () => undefined),
    };
    (Pool as unknown as jest.Mock).mockImplementation(() => fakePool);
    svc.fetchOpenApiSpec = jest.fn(async () => ({}));
    svc.extractTablesFromOpenApi = jest.fn(() => sourceTables.map((table_name) => ({ table_name })));
    svc.connectPoolWithRetry = jest.fn(async () => undefined);
    svc.localTableExists = jest.fn(async () => false);
    svc.extractColumnsFromOpenApi = jest.fn(() => [{ column_name: 'id', data_type: 'uuid' }]);
    svc.createLocalTable = jest.fn(async () => ({}));
    svc.copyTableDataFromRest = jest.fn(async () => ({ rowCount: 2, strategyLabel: 'PostgREST' }));
    svc.countSourceRows = jest.fn(async () => ({ rows: 2, method: 'rest' }));
    svc.restClient = jest.fn(() => ({}));
    svc.finalizeSchema = jest.fn(async () => undefined);
    svc.importNonPublicSchemaTables = jest.fn(async () => undefined);
    const progress = progressOf();
    const project = { dbHost: 'h', dbPort: 5432, dbUser: 'u', dbPassword: 'p', dbName: 'd' };
    return { svc, progress, project };
  }

  it('copies only the picked tables and reports picked names the source lacks', async () => {
    const { svc, progress, project } = importing(['users', 'orders', 'logs']);
    await svc.runDatabaseImport('https://x.supabase.co', { apikey: 'k' }, project, progress, undefined, {
      tables: ['public.users', 'public.orders', 'public.gone'],
    });
    const copied = (svc.copyTableDataFromRest as jest.Mock).mock.calls.map((c) => c[3]);
    expect(copied).toEqual(['users', 'orders']);
    expect(progress.database.tables).toBe(2);
    expect(progress.warnings.join('\n')).toMatch(/1 selected table\(s\) were not found in the source and were skipped: gone/);
    // A pick names exactly what to copy: the migration history table is not added to it.
    expect(svc.importNonPublicSchemaTables).not.toHaveBeenCalled();
  });

  it('copies every table, as before, when no pick is sent', async () => {
    const { svc, progress, project } = importing(['users', 'orders']);
    await svc.runDatabaseImport('https://x.supabase.co', { apikey: 'k' }, project, progress);
    expect((svc.copyTableDataFromRest as jest.Mock).mock.calls.map((c) => c[3])).toEqual(['users', 'orders']);
    expect(svc.importNonPublicSchemaTables).toHaveBeenCalled();
  });

  it('applies only the picked tables\' schema and reports a key whose target was not picked', async () => {
    const svc = service();
    svc.prepareDestinationForSchema = jest.fn(async () => undefined);
    const seen: string[] = [];
    const client = { query: jest.fn(async (sql: string) => { seen.push(sql); }), release: jest.fn() };
    const progress = progressOf();
    const dump = [
      'CREATE TABLE public.users (id integer);',
      'CREATE TABLE public.orders (id integer, user_id integer);',
      'CREATE INDEX orders_user ON public.orders USING btree (user_id);',
      'ALTER TABLE ONLY public.orders ADD CONSTRAINT orders_user_fk FOREIGN KEY (user_id) REFERENCES public.users(id);',
    ].join('\n');

    const result = await svc.applySourceSchema({ connect: jest.fn(async () => client) }, dump, progress, new Set(['orders']));

    expect(seen.join('\n')).toMatch(/public\.orders/);
    expect(seen.join('\n')).toMatch(/CREATE INDEX/);
    expect(seen.join('\n')).not.toMatch(/public\.users \(/);
    expect(result.deferred).toEqual([]);
    expect(progress.warnings.join('\n')).toMatch(/1 foreign key\(s\) were left out because the table they reference was not selected: orders → users/);
  });

  it('leaves out the indexes and foreign keys the person chose not to copy, and reports them as by choice', async () => {
    const svc = service();
    svc.prepareDestinationForSchema = jest.fn(async () => undefined);
    const seen: string[] = [];
    const client = { query: jest.fn(async (sql: string) => { seen.push(sql); }), release: jest.fn() };
    const progress = progressOf();
    const dump = [
      'CREATE TABLE public.users (id integer);',
      'CREATE TABLE public.orders (id integer, user_id integer, ref text);',
      'ALTER TABLE ONLY public.orders\n    ADD CONSTRAINT orders_pkey PRIMARY KEY (id);',
      'CREATE UNIQUE INDEX orders_ref_key ON public.orders USING btree (ref);',
      'CREATE INDEX orders_user ON public.orders USING btree (user_id);',
      'ALTER TABLE ONLY public.orders\n    ADD CONSTRAINT orders_user_fk FOREIGN KEY (user_id) REFERENCES public.users(id);',
    ].join('\n');

    const result = await svc.applySourceSchema({ connect: jest.fn(async () => client) }, dump, progress, null, {
      includeIndexes: false,
      includeForeignKeys: false,
    });

    const ran = seen.join('\n');
    expect(ran).toMatch(/PRIMARY KEY/);
    expect(ran).toMatch(/CREATE UNIQUE INDEX/);
    expect(ran).not.toMatch(/orders_user\b/);
    // Held back for after the data only if it survived the choice: nothing comes back later.
    expect(result.deferred).toEqual([]);
    expect(progress.notMigrated).toEqual([
      { kind: 'index', count: 1, reason: 'not copied (by choice)' },
      { kind: 'foreign key', count: 1, reason: 'not copied (by choice)' },
    ]);
  });

  it('counts a key cut by the pick as by choice, without the pick warning, when foreign keys are off', async () => {
    const svc = service();
    svc.prepareDestinationForSchema = jest.fn(async () => undefined);
    const client = { query: jest.fn(async () => undefined), release: jest.fn() };
    const progress = progressOf();
    const dump = [
      'CREATE TABLE public.orders (id integer, user_id integer);',
      'ALTER TABLE ONLY public.orders ADD CONSTRAINT orders_user_fk FOREIGN KEY (user_id) REFERENCES public.users(id);',
    ].join('\n');

    await svc.applySourceSchema({ connect: jest.fn(async () => client) }, dump, progress, new Set(['orders']), {
      includeIndexes: true,
      includeForeignKeys: false,
    });

    expect(progress.warnings.join('\n')).not.toMatch(/left out because the table they reference/);
    expect(progress.notMigrated).toEqual([{ kind: 'foreign key', count: 1, reason: 'not copied (by choice)' }]);
  });

  it('narrows the schema dump to the pick, listing only plain names to leave out', async () => {
    const svc = service();
    const source = {
      query: jest.fn(async () => ({ rows: [{ table_name: 'users' }, { table_name: 'logs' }, { table_name: 'odd name' }] })),
    };
    await expect(svc.unselectedSourceTables(source, new Set(['users']))).resolves.toEqual(['public.logs']);
    // A failed read excludes nothing: the statement filter still drops what was not picked.
    source.query.mockRejectedValueOnce(new Error('gone'));
    await expect(svc.unselectedSourceTables(source, new Set(['users']))).resolves.toEqual([]);
  });

  it('syncs only the picked tables', async () => {
    const svc = service();
    const destination = { query: jest.fn(), end: jest.fn(async () => undefined), connect: jest.fn() };
    (Pool as unknown as jest.Mock).mockImplementation(() => destination);
    svc.resolveSupabaseProjectRef = jest.fn(() => 'ref');
    svc.openSupabaseSourcePool = jest.fn(async () => ({ query: jest.fn(), end: jest.fn(async () => undefined) }));
    svc.connectPoolWithRetry = jest.fn(async () => undefined);
    svc.tablesInDependencyOrder = jest.fn(async () => ['users', 'orders', 'logs']);
    svc.syncTable = jest.fn(async () => ({ copied: 0, sourceRows: 1, destinationRows: 1 }));
    await svc.runSyncImport(
      'https://ref.supabase.co',
      { apikey: 'k', Authorization: 'Bearer k' },
      { supabaseDatabasePassword: 'pw', dbHost: 'h', dbPort: 5432, dbUser: 'u', dbPassword: 'p', dbName: 'db' },
      progressOf(),
      'job',
      undefined,
      { tables: ['public.logs', 'public.users'] },
    );
    expect((svc.syncTable as jest.Mock).mock.calls.map((c) => c[2])).toEqual(['users', 'logs']);
  });
});

describe('SupabaseImportService.validateAndGetInfo — the source table list', () => {
  const openApi = {
    paths: { '/users': { post: {} } },
    definitions: { users: { properties: { id: { description: '<pk/>' } } } },
  };
  function validating() {
    const svc = service();
    svc.assertPublicSourceUrl = jest.fn(async () => undefined);
    svc.validateConnection = jest.fn(async () => undefined);
    svc.fetchOpenApiSpec = jest.fn(async () => openApi);
    svc.fetchProjectName = jest.fn(async () => 'proj');
    svc.redis = fakeRedis();
    svc.prisma = { teamMember: { findMany: jest.fn(async () => [{ teamId: 'team-1' }]) } };
    return svc;
  }

  it('lists the tables from the API description when no database password is given', async () => {
    const svc = validating();
    svc.openSupabaseSourceRoute = jest.fn();
    const out = await svc.validateAndGetInfo('https://abcdefghijklmnopqrst.supabase.co', 'key');
    expect(out.catalog).toBe('api');
    expect(out.tables).toEqual([
      { schema: 'public', name: 'users', rows: null, indexes: null, primaryKey: true, uniques: null, references: [] },
    ]);
    expect(svc.openSupabaseSourceRoute).not.toHaveBeenCalled();
  });

  it('reads the source catalogue with the database password, and closes the connection', async () => {
    const svc = validating();
    const pool = {
      query: jest.fn(async () => ({
        rows: [{ schema: 'public', name: 'users', rows: 40, indexes: 2, primary_key: true, uniques: 1, references: [] },
               { schema: 'public', name: 'hidden', rows: 3, indexes: 1, primary_key: true, uniques: 0, references: ['public.users'] }],
      })),
      end: jest.fn(async () => undefined),
    };
    svc.openSupabaseSourceRoute = jest.fn(async () => ({ pool, failure: null }));
    const out = await svc.validateAndGetInfo('https://abcdefghijklmnopqrst.supabase.co', 'key', 'pw', 'user-1');
    expect(out.catalog).toBe('direct');
    expect(out.tableCount).toBe(2);
    expect(out.tables[1]).toMatchObject({ name: 'hidden', rows: 3, indexes: 1, references: ['public.users'] });
    expect(pool.end).toHaveBeenCalled();
  });

  it('falls back to the API list when the password does not open a connection, without saying why', async () => {
    const svc = validating();
    svc.openSupabaseSourceRoute = jest.fn(async () => ({
      pool: null,
      failure: { summary: 'direct: 28P01 password authentication failed', passwordRejected: true },
    }));
    const out = await svc.validateAndGetInfo('https://abcdefghijklmnopqrst.supabase.co', 'key', 'wrong', 'user-1');
    expect(out.catalog).toBe('api');
    expect(out.directError).toBe('could not connect with these credentials');
    expect(out.directError).not.toContain('wrong');
  });
});

describe('SupabaseImportService — a database password is never a guessing oracle (SEC-48)', () => {
  const REF = 'abcdefghijklmnopqrst';
  const VICTIM = 'victimvictimvictim01';
  const URL_OK = `https://${REF}.supabase.co`;
  const jwt = (payload: object) =>
    `h.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.sig`;
  const pgError = (code: string, message: string) => Object.assign(new Error(message), { code });

  function validating(redis = fakeRedis(), teams: string[] = ['team-1']) {
    const svc = service();
    svc.assertPublicSourceUrl = jest.fn(async () => undefined);
    svc.validateConnection = jest.fn(async () => undefined);
    svc.fetchOpenApiSpec = jest.fn(async () => ({ paths: {}, definitions: {} }));
    svc.fetchProjectName = jest.fn(async () => 'proj');
    svc.openSupabaseSourceRoute = jest.fn(async () => ({
      pool: null,
      failure: { summary: 'direct: 28P01 password authentication failed', passwordRejected: true },
    }));
    svc.redis = redis;
    svc.prisma = { teamMember: { findMany: jest.fn(async () => teams.map((teamId) => ({ teamId }))) } };
    return svc;
  }
  const nothingWentOut = (svc: any) => {
    expect(svc.assertPublicSourceUrl).not.toHaveBeenCalled();
    expect(svc.validateConnection).not.toHaveBeenCalled();
    expect(svc.openSupabaseSourceRoute).not.toHaveBeenCalled();
    expect(svc.redis.eval).not.toHaveBeenCalled();
  };

  describe('the project ref comes from the URL only', () => {
    it('refuses a password for a URL that is not <ref>.supabase.co, before any network call', async () => {
      const svc = validating();
      await expect(
        svc.validateAndGetInfo('https://attacker.example.com', jwt({ ref: VICTIM, role: 'service_role' }), 'guess', 'u1'),
      ).rejects.toMatchObject({ status: 400 });
      nothingWentOut(svc);
    });

    it.each(['short123', 'a'.repeat(33), 'abc_defghijklmnopqrs'])(
      'refuses a password for a malformed ref host %s',
      async (ref) => {
        const svc = validating();
        await expect(svc.validateAndGetInfo(`https://${ref}.supabase.co`, 'key', 'guess', 'u1')).rejects.toMatchObject({
          status: 400,
        });
        nothingWentOut(svc);
      },
    );

    it('refuses a key whose ref claim names another project, before any network call', async () => {
      const svc = validating();
      await expect(
        svc.validateAndGetInfo(URL_OK, jwt({ ref: VICTIM, role: 'service_role' }), 'guess', 'u1'),
      ).rejects.toThrow('The service role key belongs to a different project than the URL');
      nothingWentOut(svc);
    });

    it('tries the password on the URL project when the claim matches or the key has none', async () => {
      for (const key of [jwt({ ref: REF, role: 'service_role' }), 'sb_secret_opaque']) {
        const svc = validating();
        await svc.validateAndGetInfo(URL_OK, key, 'pw', 'u1');
        expect(svc.openSupabaseSourceRoute).toHaveBeenCalledWith(REF, 'pw');
      }
    });

    it('still validates a custom URL without a password, API only', async () => {
      const svc = validating();
      const out = await svc.validateAndGetInfo('https://api.example.com', jwt({ ref: VICTIM }), undefined, 'u1');
      expect(out.catalog).toBe('api');
      expect(svc.openSupabaseSourceRoute).not.toHaveBeenCalled();
      expect(svc.redis.eval).not.toHaveBeenCalled();
    });

    it('resolveSupabaseProjectRef never takes the ref from the key', () => {
      const svc = service();
      expect(svc.resolveSupabaseProjectRef('https://attacker.example.com', jwt({ ref: VICTIM }))).toBeNull();
      expect(svc.resolveSupabaseProjectRef(URL_OK, jwt({ ref: VICTIM }))).toBeNull();
      expect(svc.resolveSupabaseProjectRef(URL_OK, jwt({ ref: REF }))).toBe(REF);
      expect(svc.resolveSupabaseProjectRef(URL_OK, 'sb_secret_opaque')).toBe(REF);
    });
  });

  describe('password checks are rate limited', () => {
    it('allows 5 per user per window, then answers 429 without probing', async () => {
      const svc = validating();
      for (let i = 0; i < 5; i++) await svc.validateAndGetInfo(URL_OK, 'key', 'pw', 'u1');
      const err = await svc.validateAndGetInfo(URL_OK, 'key', 'pw', 'u1').catch((e: any) => e);
      expect(err.getStatus()).toBe(429);
      expect(err.message).toBe(SupabaseImportService.PASSWORD_CHECK_LIMITED);
      expect(svc.openSupabaseSourceRoute).toHaveBeenCalledTimes(5);
      expect(svc.redis.eval.mock.calls[0][3]).toBe('600');
    });

    it('allows 10 per team across its members', async () => {
      const redis = fakeRedis();
      const svc = validating(redis);
      for (let i = 0; i < 10; i++) await svc.validateAndGetInfo(URL_OK, 'key', 'pw', `user-${i}`);
      const err = await svc.validateAndGetInfo(URL_OK, 'key', 'pw', 'user-new').catch((e: any) => e);
      expect(err.getStatus()).toBe(429);
      expect(svc.openSupabaseSourceRoute).toHaveBeenCalledTimes(10);
    });

    it('does not count calls without a password', async () => {
      const svc = validating();
      for (let i = 0; i < 8; i++) await svc.validateAndGetInfo(URL_OK, 'key', undefined, 'u1');
      expect(svc.redis.eval).not.toHaveBeenCalled();
    });

    it('fails closed when the counter is unavailable or the caller unknown', async () => {
      const down = validating(fakeRedis(true));
      await expect(down.validateAndGetInfo(URL_OK, 'key', 'pw', 'u1')).rejects.toMatchObject({ status: 503 });
      expect(down.openSupabaseSourceRoute).not.toHaveBeenCalled();
      const anon = validating();
      await expect(anon.validateAndGetInfo(URL_OK, 'key', 'pw')).rejects.toMatchObject({ status: 403 });
      expect(anon.openSupabaseSourceRoute).not.toHaveBeenCalled();
    });
  });

  describe('probing stops at the first wrong-password answer', () => {
    afterEach(() => (Pool as unknown as jest.Mock).mockReset());

    it('does not try the pooler, nor retry, once the direct endpoint rejects the password', async () => {
      (Pool as unknown as jest.Mock).mockReset();
      const svc = service();
      svc.sourceConnByRef = new Map();
      const connect = jest.fn(async () => {
        throw pgError('28P01', 'password authentication failed for user "postgres"');
      });
      (Pool as unknown as jest.Mock).mockImplementation(() => ({ connect, end: jest.fn(async () => undefined) }));
      const route = await svc.openSupabaseSourceRoute(REF, 'guess');
      expect(route.pool).toBeNull();
      expect(route.failure.passwordRejected).toBe(true);
      expect(route.failure.summary).toContain('pooler: not tried');
      expect(Pool).toHaveBeenCalledTimes(1);
      expect(connect).toHaveBeenCalledTimes(1);
    });

    it('ends the pooler round at the first rejection, and closes probes that answer later', async () => {
      const svc = service();
      svc.sourceConnByRef = new Map();
      svc.connectPoolWithRetry = jest.fn(async () => {
        throw Object.assign(new Error('connect ENETUNREACH'), { code: 'ENETUNREACH' });
      });
      const late: Array<() => void> = [];
      const ends: jest.Mock[] = [];
      (Pool as unknown as jest.Mock).mockImplementation((opts: any) => {
        const end = jest.fn(async () => undefined);
        ends.push(end);
        return {
          end,
          connect: jest.fn(() =>
            opts.host === 'aws-1-eu-central-1.pooler.supabase.com'
              ? Promise.reject(pgError('28P01', 'password authentication failed'))
              : new Promise((resolve) => late.push(() => resolve({ release: jest.fn() }))),
          ),
        };
      });
      const route = await svc.openSupabaseSourceRoute(REF, 'guess');
      expect(route.pool).toBeNull();
      expect(route.failure.passwordRejected).toBe(true);
      // The rest answer after the verdict: none becomes a route, and each is closed.
      late.forEach((go) => go());
      await new Promise((r) => setImmediate(r));
      expect(svc.sourceConnByRef.size).toBe(0);
      expect(ends.every((end) => end.mock.calls.length === 1)).toBe(true);
    });
  });

  describe('what the caller is told', () => {
    it('says only "could not connect with these credentials", whatever the reason', async () => {
      const reasons = [
        { pool: null, failure: { summary: 'direct: 28P01 password authentication failed', passwordRejected: true } },
        { pool: null, failure: { summary: 'pooler: tenant or user not found, 34 of 34', passwordRejected: false } },
        {
          pool: { query: jest.fn(async () => { throw pgError('42501', 'permission denied'); }), end: jest.fn(async () => undefined) },
          failure: null,
        },
      ];
      for (const route of reasons) {
        const svc = validating();
        svc.openSupabaseSourceRoute = jest.fn(async () => route);
        const out = await svc.validateAndGetInfo(URL_OK, 'key', 'pw', 'u1');
        expect(out.directError).toBe('could not connect with these credentials');
      }
    });
  });
});
