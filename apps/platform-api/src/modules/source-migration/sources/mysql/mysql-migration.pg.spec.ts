/**
 * A MySQL migration end to end into a real PostgreSQL database: validate, start and run through the service, the
 * source a fake server that speaks the MySQL wire protocol (fake-mysql.testing-spec.ts; there is no MySQL server
 * in CI or on a developer machine by default), the target a throwaway database. Checks the generated schema (types,
 * keys, indexes, foreign keys, enum checks, identities) and every copied value. Runs only with MIGRATION_PG_TEST_URL:
 *   MIGRATION_PG_TEST_URL=postgresql://127.0.0.1/postgres npx jest mysql-migration.pg
 */
jest.mock('../../../projects/projects.service', () => ({ ProjectsService: class {} }));
jest.mock('../../../auth/keycloak-admin.service', () => ({ KeycloakAdminService: class {} }));

process.env.DB_CRED_ENC_KEY = process.env.DB_CRED_ENC_KEY || Buffer.alloc(32, 5).toString('base64');

import { Logger } from '@nestjs/common';
import { Pool } from 'pg';
import { EnvMigrationFeatureGate, setMigrationFeatureGate } from '../../features';
import { freshDatabase } from '../../targets/pg-test-db.testing-spec';
import { MysqlMigrationService, type MysqlJobData, type MysqlValidation } from './mysql-migration.service';
import { MYSQL_JOB_NAME } from './mysql-run-keys';
import { MysqlLoopbackDialer, quietMysql2Warnings, startFakeMysql, catalogAnswer, type FakeDatabase, type FakeMysql } from './fake-mysql.testing-spec';

const url = process.env.MIGRATION_PG_TEST_URL;
const d = url ? describe : describe.skip;

const PASSWORD = 'Src-Pa55word!';

const DB: FakeDatabase = {
  name: 'shop',
  views: ['order_totals'],
  tables: [
    {
      name: 'customers',
      autoIncrement: '501',
      columns: [
        { name: 'id', columnType: 'int unsigned', nullable: false, extra: 'auto_increment' },
        { name: 'name', columnType: 'varchar(100)', nullable: false, charLength: 100, collation: 'utf8mb4_0900_ai_ci' },
        { name: 'active', columnType: 'tinyint(1)', default: '1' },
        { name: 'level', columnType: 'tinyint(1)' },
        { name: 'note', columnType: 'text' },
        { name: 'balance', columnType: 'decimal(10,2)', precision: 10, scale: 2 },
        { name: 'big', columnType: 'bigint unsigned' },
        { name: 'born', columnType: 'date' },
        { name: 'created', columnType: 'datetime(3)', dtPrec: 3 },
        { name: 'seen', columnType: 'timestamp', default: 'CURRENT_TIMESTAMP', extra: 'default_generated' },
        { name: 'dur', columnType: 'time' },
        { name: 'meta', columnType: 'json' },
        { name: 'mood', columnType: "enum('sad','ok','happy')" },
        { name: 'tags', columnType: "set('a','b','c')" },
        { name: 'raw', columnType: 'varbinary(16)', charLength: 16 },
        { name: 'ratio', columnType: 'double' },
        { name: 'yr', columnType: 'year' },
      ],
      indexes: [
        { name: 'PRIMARY', unique: true, cols: [{ name: 'id' }] },
        { name: 'customers_name_uq', unique: true, cols: [{ name: 'name' }] },
      ],
      data: [
        ['1', 'Ada', '1', '0', 'tab\there\nnew line \\ back ü', '12.50', '18446744073709551615', '1990-01-02', '2024-05-06 07:08:09.123', '2024-05-06 07:08:09', '-12:30:00', '{"a": 1, "q": "quote\\"s"}', 'happy', 'a,c', Buffer.from([0, 1, 0xfe, 0xff]), '1.5e300', '2024'],
        ['2', 'Linus', '0', '2', null, '-0.01', '0', '0000-00-00', '0000-00-00 00:00:00', '2025-12-31 23:59:59', '838:59:59', 'null', 'sad', '', Buffer.alloc(0), '-0', '1901'],
        ['500', 'Grace', null, null, '', null, null, null, null, '2024-01-01 00:00:00', null, null, null, null, null, null, null],
      ],
    },
    {
      name: 'orders',
      autoIncrement: '4',
      columns: [
        { name: 'id', columnType: 'bigint', nullable: false, extra: 'auto_increment' },
        { name: 'customer_id', columnType: 'int unsigned', nullable: false },
        { name: 'total', columnType: 'decimal(12,2)', precision: 12, scale: 2 },
      ],
      indexes: [
        { name: 'PRIMARY', unique: true, cols: [{ name: 'id' }] },
        { name: 'orders_customer', unique: false, cols: [{ name: 'customer_id' }] },
      ],
      fks: [{ name: 'orders_customer_fk', cols: ['customer_id'], refTable: 'customers', refCols: ['id'], onDelete: 'CASCADE' }],
      data: [
        ['1', '1', '10.00'],
        ['2', '1', '20.00'],
        ['3', '500', '0.10'],
      ],
    },
    { name: 'left_behind', columns: [{ name: 'id', columnType: 'int', nullable: false }], indexes: [], data: [['1']] },
  ],
};

d('MySQL migration into PostgreSQL', () => {
  let target: Awaited<ReturnType<typeof freshDatabase>>;
  let server: FakeMysql;
  let quiet: jest.SpyInstance;
  const logged: string[] = [];

  beforeAll(async () => {
    quiet = quietMysql2Warnings();
    for (const level of ['warn', 'log', 'error'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((m: unknown) => void logged.push(String(m)));
    }
    MysqlMigrationService.CONNECT_FAILURE_MS = 50;
    setMigrationFeatureGate(new EnvMigrationFeatureGate({ MIGRATION_SOURCE_MYSQL: 'on' }));
    target = await freshDatabase(url!, 'mig_mysql_target_test');
    server = await startFakeMysql({ answer: (sql) => catalogAnswer(DB, sql) });
  }, 60_000);

  afterAll(async () => {
    setMigrationFeatureGate(new EnvMigrationFeatureGate({}));
    quiet.mockRestore();
    await server?.close();
    await target?.drop();
  });

  function service(dest = target) {
    const t = new URL(dest.url);
    const project = {
      id: 'p1', name: 'app', slug: 'app', teamId: 't1',
      dbHost: t.hostname, dbPort: Number(t.port || 5432), dbUser: decodeURIComponent(t.username) || 'x',
      dbPassword: decodeURIComponent(t.password) || 'x', dbName: t.pathname.slice(1),
    };
    const queue = { add: jest.fn(async () => ({ id: '1', remove: async () => undefined })), getJob: jest.fn(async () => null) };
    const activity = { append: jest.fn(async () => undefined) };
    const update = jest.fn(async () => undefined);
    const svc = new MysqlMigrationService(
      { create: jest.fn(async () => project), forceDelete: jest.fn() } as any,
      {
        teamMember: { findUnique: async () => ({}) },
        subscription: { findUnique: async () => ({ plan: { maxDbSizeBytes: BigInt(1024 * 1024 * 1024) } }) },
        project: { update },
      } as any,
      activity as any,
      queue as any,
      { getClient: () => ({ eval: async () => 1, set: async () => 'OK', get: async () => null }) } as any,
    );
    (svc as any).dialer = new MysqlLoopbackDialer(true);
    (svc as any).targetPool = () => {
      const p = new Pool({ connectionString: dest.url, max: 2 });
      p.on('error', () => undefined);
      return p;
    };
    return { svc, queue, activity, update };
  }

  const input = (port = server.port) => ({ teamId: 't1', host: 'db.example.com', port, user: 'reader', password: PASSWORD, database: 'shop' });

  it('validates, then copies schema and rows with every value intact', async () => {
    const { svc, queue, activity, update } = service();

    const v = (await svc.validate(input(), 'user-1')) as MysqlValidation;
    expect(v.version).toBe('MySQL 8.0.36');
    expect(v.tables.map((t) => t.name).sort()).toEqual(['customers', 'left_behind', 'orders']);
    expect(v.tables.find((t) => t.name === 'orders')).toMatchObject({ primaryKey: true, indexes: 1, references: ['public.customers'] });
    expect(v.notMigrated).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'view', name: 'order_totals' })]));

    await svc.start({ ...input(), name: 'app', tables: ['public.customers', 'public.orders'] }, 'user-1');
    const data = (queue.add.mock.calls[0] as unknown as [string, MysqlJobData])[1];
    expect(data.source).not.toContain(PASSWORD);
    const job: any = {
      id: '1', name: MYSQL_JOB_NAME, data,
      updateProgress: jest.fn(async () => undefined),
      updateData: async (x: any) => (job.data = x),
      getState: async () => 'active',
    };
    const result = await svc.process(job, () => false);

    if (result.database.failedTables.length) console.log(result.warnings, result.tables);
    expect(result.database.failedTables).toEqual([]);
    expect(result.database.tables).toBe(2);
    expect(result.database.rows).toBe(6);
    expect(result.tables!.every((t) => !t.rowCountMismatch)).toBe(true);
    expect(result.notMigrated).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'table', ids: ['left_behind'] })]));
    const warnings = result.warnings.join('\n');
    expect(warnings).toMatch(/1 tinyint\(1\) column\(s\) were copied as smallint.*customers\.level/);
    expect(warnings).toMatch(/2 zero date\(s\).*became NULL.*customers/);

    // Types, as the mapping table says.
    const cols = await target.pool.query(
      `select column_name as c, data_type as t, is_nullable as n, coalesce(character_maximum_length, numeric_precision) as p, numeric_scale as s
         from information_schema.columns where table_schema = 'public' and table_name = 'customers' order by ordinal_position`,
    );
    const types = Object.fromEntries(cols.rows.map((r) => [r.c, r.t]));
    expect(types).toEqual({
      id: 'bigint', name: 'character varying', active: 'boolean', level: 'smallint', note: 'text', balance: 'numeric', big: 'numeric',
      born: 'date', created: 'timestamp without time zone', seen: 'timestamp with time zone', dur: 'interval', meta: 'jsonb',
      mood: 'text', tags: 'ARRAY', raw: 'bytea', ratio: 'double precision', yr: 'smallint',
    });

    // Values: every digit, byte and character.
    const rows = await target.pool.query(`
      select id, name, active, level, note, balance::text, big::text, born::text, created::text, seen at time zone 'UTC' as seen_utc,
             dur::text, meta::text, mood, tags, encode(raw, 'hex') as raw, ratio::text, yr
        from public.customers order by id`);
    expect(rows.rows[0]).toMatchObject({
      id: '1', name: 'Ada', active: true, level: 0, note: 'tab\there\nnew line \\ back ü', balance: '12.50', big: '18446744073709551615',
      born: '1990-01-02', created: '2024-05-06 07:08:09.123', dur: '-12:30:00', meta: '{"a": 1, "q": "quote\\"s"}', mood: 'happy',
      tags: ['a', 'c'], raw: '0001feff', ratio: '1.5e+300', yr: 2024,
    });
    expect(rows.rows[0].seen_utc.toISOString?.() ?? String(rows.rows[0].seen_utc)).toMatch(/2024-05-06/);
    expect(rows.rows[1]).toMatchObject({ id: '2', active: false, level: 2, note: null, born: null, created: null, dur: '838:59:59', meta: 'null', tags: [], raw: '', ratio: '-0' });
    expect(rows.rows[2]).toMatchObject({ id: '500', active: null, note: '', mood: null, tags: null });

    // Keys, indexes, the enum check and the foreign key came across; identities continue past AUTO_INCREMENT.
    const objects = await target.pool.query(`
      select
        (select count(*)::int from pg_constraint where contype = 'f' and conrelid = 'public.orders'::regclass) as fks,
        (select confdeltype from pg_constraint where contype = 'f' and conrelid = 'public.orders'::regclass) as on_delete,
        (select count(*)::int from pg_constraint where contype = 'c' and conrelid = 'public.customers'::regclass) as checks,
        (select count(*)::int from pg_indexes where schemaname = 'public' and indexname = 'customers_name_uq') as uq,
        (select count(*)::int from pg_indexes where schemaname = 'public' and indexname = 'orders_customer') as idx,
        (select to_regclass('public.left_behind')) as left_behind`);
    expect(objects.rows[0]).toEqual({ fks: 1, on_delete: 'c', checks: 1, uq: 1, idx: 1, left_behind: null });
    const ins = await target.pool.query(`insert into public.customers (name) values ('New') returning id::int, active, seen is not null as seen`);
    expect(ins.rows[0]).toEqual({ id: 501, active: true, seen: true });
    await expect(target.pool.query(`insert into public.customers (name, mood) values ('Bad', 'angry')`)).rejects.toThrow(/check constraint/);
    const ord = await target.pool.query(`insert into public.orders (customer_id) values (1) returning id::int`);
    expect(ord.rows[0].id).toBe(4);

    // Every statement sent to the source only read.
    for (const raw of server.queries) {
      const s = raw.replace(/\s+/g, ' ').trim().replace(/'[^']*'/g, "''");
      expect(s).not.toMatch(/\b(?:INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|GRANT|LOAD|OUTFILE|DUMPFILE)\b/i);
    }

    // The credentials left the job, the report was written, and no log line carries a password.
    expect(job.data.source).toBe('');
    expect(update).toHaveBeenCalled();
    expect(activity.append).toHaveBeenCalledWith('p1', expect.objectContaining({ kind: 'mysql_migration.completed' }));
    for (const line of logged) expect(line).not.toContain(PASSWORD);
  }, 60_000);

  it('a table whose value cannot be carried fails alone, with a reason; the tables after it still copy', async () => {
    const dest = await freshDatabase(url!, 'mig_mysql_target_test2');
    const bad: FakeDatabase = {
      name: 'shop',
      tables: [
        { name: 'a_bad', columns: [{ name: 'id', columnType: 'int', nullable: false }, { name: 'v', columnType: 'text' }], indexes: [], data: [['1', 'ok'], ['2', 'nul\u0000inside']] },
        { name: 'b_good', columns: [{ name: 'id', columnType: 'int', nullable: false }], indexes: [], data: [['1'], ['2'], ['3']] },
      ],
    };
    const other = await startFakeMysql({ answer: (sql) => catalogAnswer(bad, sql) });
    try {
      const { svc, queue } = service(dest);
      await svc.start({ ...input(other.port), name: 'app' }, 'user-1');
      const data = (queue.add.mock.calls[0] as unknown as [string, MysqlJobData])[1];
      const job: any = { id: '2', name: MYSQL_JOB_NAME, data, updateProgress: jest.fn(async () => undefined), updateData: async (x: any) => (job.data = x), getState: async () => 'active' };
      const result = await svc.process(job, () => false);
      expect(result.database.failedTables).toEqual(['a_bad']);
      expect(result.database.rows).toBe(3);
      expect(result.tables!.find((t) => t.table === 'a_bad')!.note).toMatch(/^Not copied: .*NUL/);
      expect(result.warnings.join('\n')).toMatch(/reconnected to the source after a table failed/);
      // The failed table's COPY was one statement: nothing half copied.
      expect((await dest.pool.query('select count(*)::int as n from public.a_bad')).rows[0].n).toBe(0);
      expect((await dest.pool.query('select count(*)::int as n from public.b_good')).rows[0].n).toBe(3);
    } finally {
      await other.close();
      await dest.drop();
    }
  }, 60_000);
});
