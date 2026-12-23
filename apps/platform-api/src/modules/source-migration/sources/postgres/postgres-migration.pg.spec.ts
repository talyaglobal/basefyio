/**
 * A PostgreSQL migration end to end, one real database into another: the schema through the pg_dump child, the
 * rows through COPY in one snapshot, foreign keys and triggers after the load, sequences last. Compares row counts
 * and a checksum of every copied table. Runs only with MIGRATION_PG_TEST_URL (a throwaway server whose pg_dump on
 * PATH is at least its version), e.g.
 *   MIGRATION_PG_TEST_URL=postgresql://postgres:pw@127.0.0.1:55439/postgres npx jest postgres-migration.pg
 * With TLS on the server the connection is the production one (encrypted, the certificate trusted by the explicit
 * opt-in); without TLS (the CI service container) the test dialer connects in the clear.
 */
jest.mock('../../../projects/projects.service', () => ({ ProjectsService: class {} }));
jest.mock('../../../auth/keycloak-admin.service', () => ({ KeycloakAdminService: class {} }));

process.env.DB_CRED_ENC_KEY = process.env.DB_CRED_ENC_KEY || Buffer.alloc(32, 5).toString('base64');

import { Pool } from 'pg';
import { EnvMigrationFeatureGate, setMigrationFeatureGate } from '../../features';
import { freshDatabase } from '../../targets/pg-test-db.testing-spec';
import { LoopbackDialer, testDumper } from './loopback-dialer.testing-spec';
import { localPgDumpMajor } from '../../schema/pg-dump-child';
import { PostgresSession } from './postgres-source';
import { POSTGRES_JOB_NAME, PostgresMigrationService, REFUSED_BY_PROJECT, type PostgresJobData, type PostgresValidation } from './postgres-migration.service';

const url = process.env.MIGRATION_PG_TEST_URL;
const d = url ? describe : describe.skip;

const SEED = `
  create type mood as enum ('sad', 'ok', 'happy');
  create table customers (
    id serial primary key,
    name text not null,
    mood mood,
    tags text[],
    meta jsonb,
    created timestamptz not null default '2024-05-06 07:08:09+00',
    price numeric(10, 2),
    uid uuid,
    name_upper text generated always as (upper(name)) stored
  );
  create index customers_name_idx on customers (name);
  create table orders (
    id bigint generated always as identity primary key,
    customer_id int not null references customers (id),
    total numeric,
    note text
  );
  create function touch_note() returns trigger language plpgsql as $$
    begin new.note := coalesce(new.note, '') || '!'; return new; end $$;
  create trigger orders_touch before insert on orders for each row execute function touch_note();
  create table events (id int not null, at date not null, payload text, primary key (id, at)) partition by range (at);
  create table events_2024 partition of events for values from ('2024-01-01') to ('2025-01-01');
  create table events_2025 partition of events for values from ('2025-01-01') to ('2026-01-01');
  create sequence standalone_seq;
  create table left_behind (id int primary key, v text);
  create schema other;
  create table other.elsewhere (i int);

  insert into customers (name, mood, tags, meta, price, uid)
  select 'name ' || g || case when g % 7 = 0 then E'\\ttab\\nline \\\\ back ü' else '' end,
         (array['sad', 'ok', 'happy'])[1 + g % 3]::mood,
         case when g % 5 = 0 then null else array['a' || g, 'b'] end,
         jsonb_build_object('n', g, 'q', 'quote"s'),
         g * 1.25,
         md5(g::text)::uuid
    from generate_series(1, 200) g;
  insert into orders (customer_id, total, note)
  select 1 + g % 200, g * 0.5, case when g % 3 = 0 then null else 'n' || g end from generate_series(1, 500) g;
  insert into events select g, date '2024-06-01' + (g * 5), 'p' || g from generate_series(1, 100) g;
  insert into left_behind values (1, 'x');
  select setval('customers_id_seq', 250);
  select setval('standalone_seq', 555);
`;

const CHECKSUM = (t: string) => `select count(*)::int as n, md5(coalesce(string_agg(x::text, '|' order by x::text), '')) as sum from ${t} x`;

d('PostgreSQL migration from one database into another', () => {
  let source: Awaited<ReturnType<typeof freshDatabase>>;
  let target: Awaited<ReturnType<typeof freshDatabase>>;
  let plain = false;

  beforeAll(async () => {
    // Short, so refusals answer quickly, but long enough for a real sign-in on a busy machine.
    PostgresMigrationService.CONNECT_FAILURE_MS = 1_000;
    setMigrationFeatureGate(new EnvMigrationFeatureGate({ MIGRATION_SOURCE_POSTGRES: 'on' }));
    source = await freshDatabase(url!, 'mig_pg_source_test');
    target = await freshDatabase(url!, 'mig_pg_target_test');
    await source.pool.query(SEED);
    const { rows } = await source.pool.query(`show ssl`);
    plain = rows[0]?.ssl !== 'on';
  }, 60_000);

  afterAll(async () => {
    setMigrationFeatureGate(new EnvMigrationFeatureGate({}));
    await source?.drop();
    await target?.drop();
  });

  function service(dest = target) {
    const t = new URL(dest.url);
    const project = {
      id: 'p1', name: 'app', slug: 'app', teamId: 't1',
      dbHost: t.hostname, dbPort: Number(t.port), dbUser: decodeURIComponent(t.username),
      dbPassword: decodeURIComponent(t.password) || 'x', dbName: t.pathname.slice(1),
    };
    const queue = { add: jest.fn(async () => ({ id: '1', remove: async () => undefined })), getJob: jest.fn(async () => null) };
    const activity = { append: jest.fn(async () => undefined) };
    const svc = new PostgresMigrationService(
      { create: jest.fn(async () => project), forceDelete: jest.fn() } as any,
      {
        teamMember: { findUnique: async () => ({}) },
        subscription: { findUnique: async () => ({ plan: { maxDbSizeBytes: BigInt(1024 * 1024 * 1024) } }) },
        project: { update: async () => undefined },
      } as any,
      activity as any,
      queue as any,
      { getClient: () => ({ eval: async () => 1, set: async () => 'OK', get: async () => null }) } as any,
    );
    const dialer = new LoopbackDialer(plain);
    (svc as any).dialer = dialer;
    (svc as any).sourceOptions = { dumpSchema: testDumper(plain) };
    (svc as any).targetPool = () => {
      const p = new Pool({ connectionString: dest.url, max: 2 });
      p.on('error', () => undefined);
      return p;
    };
    return { svc, queue, activity, dialer };
  }

  function jobOf(queue: ReturnType<typeof service>['queue']): any {
    const data = (queue.add.mock.calls[0] as unknown as [string, PostgresJobData])[1];
    const job: any = {
      id: '1', name: POSTGRES_JOB_NAME, data,
      updateProgress: jest.fn(async () => undefined),
      updateData: async (x: any) => (job.data = x),
      getState: async () => 'active',
    };
    return job;
  }

  function input() {
    const s = new URL(source.url);
    return {
      host: s.hostname,
      port: Number(s.port || 5432),
      user: decodeURIComponent(s.username),
      password: decodeURIComponent(s.password),
      database: s.pathname.slice(1),
      ...(plain ? {} : { trustCertificate: true }),
      teamId: 't1',
    };
  }

  it('validates, then copies schema and rows; counts and checksums match', async () => {
    const { svc, queue, activity, dialer } = service();

    const v = (await svc.validate(input(), 'user-1')) as PostgresValidation;
    expect(v.version).toMatch(/^PostgreSQL \d+/);
    expect(v.tables.map((t) => t.name).sort()).toEqual(['customers', 'events', 'left_behind', 'orders']);
    expect(v.tables.find((t) => t.name === 'events')!.rows).not.toBeUndefined();
    expect(v.notMigrated).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'schema', name: 'other', count: 1 })]));
    // The test login owns the tables: it can write, which is a warning, not a refusal.
    expect(v.canWrite).toBe(true);
    expect(v.writeWarning).toContain('pg_read_all_data');

    await svc.start({ ...input(), name: 'app', tables: ['public.customers', 'public.orders', 'public.events'] }, 'user-1');
    const data = (queue.add.mock.calls[0] as unknown as [string, PostgresJobData])[1];
    // The stored source is encrypted: it must not be plain text. (A substring check of the two-letter test
    // password flaked: random ciphertext contains "pw" in about 1 run in 15.)
    expect(data.source).toMatch(/^enc:v1:/);
    const job: any = {
      id: '1', name: POSTGRES_JOB_NAME, data,
      updateProgress: jest.fn(async () => undefined),
      updateData: async (x: any) => (job.data = x),
      getState: async () => 'active',
    };
    const checksBefore = dialer.checks;
    const result = await svc.process(job, () => false);

    // Every connection of the run went through the dialer's check again (holder, worker, pg_dump).
    expect(dialer.checks - checksBefore).toBeGreaterThanOrEqual(3);
    if (result.database.failedTables.length) console.log(result.warnings);
    expect(result.database.failedTables).toEqual([]);
    expect(result.database.tables).toBe(3);
    expect(result.database.rows).toBe(800);
    expect(result.tables!.every((t) => !t.rowCountMismatch)).toBe(true);
    expect(result.verification!.rowsInTarget).toBe(800);
    expect(result.notMigrated).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'table', count: 1, ids: ['left_behind'] }),
      expect.objectContaining({ kind: 'schema', name: 'other' }),
    ]));

    for (const t of ['public.customers', 'public.orders', 'public.events', 'public.events_2024', 'public.events_2025']) {
      const [a, b] = await Promise.all([source.pool.query(CHECKSUM(t)), target.pool.query(CHECKSUM(t))]);
      expect({ t, ...b.rows[0] }).toEqual({ t, ...a.rows[0] });
    }
    // Not picked: not created.
    const left = await target.pool.query(`select to_regclass('public.left_behind') as r`);
    expect(left.rows[0].r).toBeNull();

    // Foreign key, trigger and index came across after the data.
    const objects = await target.pool.query(`
      select
        (select count(*)::int from pg_constraint where contype = 'f' and conrelid = 'public.orders'::regclass) as fks,
        (select count(*)::int from pg_trigger where not tgisinternal and tgrelid = 'public.orders'::regclass) as triggers,
        (select count(*)::int from pg_indexes where schemaname = 'public' and indexname = 'customers_name_idx') as idx,
        (select attgenerated from pg_attribute where attrelid = 'public.customers'::regclass and attname = 'name_upper') as gen,
        (select relkind from pg_class where oid = 'public.events'::regclass) as events_kind`);
    expect(objects.rows[0]).toEqual({ fks: 1, triggers: 1, idx: 1, gen: 's', events_kind: 'p' });

    // Sequences last: past the source's position, so new rows get new ids.
    const seq = await target.pool.query(`select nextval('public.customers_id_seq')::int as c, nextval('public.standalone_seq')::int as s`);
    expect(seq.rows[0].c).toBeGreaterThan(250);
    expect(seq.rows[0].s).toBe(556);
    const ins = await target.pool.query(`insert into orders (customer_id, total) values (1, 1) returning id::int, note`);
    expect(ins.rows[0].id).toBeGreaterThan(500);
    expect(ins.rows[0].note).toBe('!');

    // The source is only read.
    const src = await source.pool.query(`select (select count(*)::int from orders) as o, (select last_value::int from standalone_seq) as s`);
    expect(src.rows[0]).toEqual({ o: 500, s: 555 });

    // The credentials left the job, and nothing written down carries the password.
    expect(job.data.source).toBe('');
    expect(job.data.dbPassword).toBe('');
    const pw = input().password;
    if (pw && pw.length >= 4) {
      expect(JSON.stringify(result)).not.toContain(pw);
      expect(JSON.stringify(activity.append.mock.calls)).not.toContain(pw);
    }
  }, 120_000);

  it('a run that another worker takes over copies what is missing and nothing twice', async () => {
    await source.pool.query(`create table keyless (v text); insert into keyless select 'v' || g from generate_series(1, 40) g`);
    const dest = await freshDatabase(url!, 'mig_pg_takeover_test');
    try {
      const { svc, queue } = service(dest);
      await svc.start({ ...input(), name: 'app', tables: ['public.customers', 'public.keyless', 'public.orders'] }, 'user-1');
      const job = jobOf(queue);
      const data = job.data;
      await svc.process(job, () => false);
      // As the first worker left it: gone before the orders and before foreign keys and triggers.
      await dest.pool.query('drop trigger orders_touch on orders; alter table orders drop constraint orders_customer_id_fkey; truncate orders');

      job.data = data;
      job.attemptsStarted = 2;
      const result = await svc.process(job, () => false);
      expect(result.database).toMatchObject({ tables: 3, rows: 740, failedTables: [] });
      expect(result.tables!.filter((t) => t.note).map((t) => t.table).sort()).toEqual(['customers', 'keyless']);
      for (const t of ['public.customers', 'public.keyless', 'public.orders']) {
        const [x, y] = await Promise.all([source.pool.query(CHECKSUM(t)), dest.pool.query(CHECKSUM(t))]);
        expect({ t, ...y.rows[0] }).toEqual({ t, ...x.rows[0] });
      }
    } finally {
      await dest.drop();
      await source.pool.query('drop table keyless');
    }
  }, 120_000);

  it('checks the name again on every connection: a name that turns private after connecting is refused', async () => {
    // Public (here: the loopback test server) for the first connection, a private address afterwards (DNS rebinding).
    const answers = ['127.0.0.1'];
    const resolve = async () => [{ address: answers.shift() ?? '10.0.0.7', family: 4 }];
    const dialer = new LoopbackDialer(plain, resolve);
    const s = new URL(source.url);
    const creds = {
      host: 'db.rebind.example.com', port: Number(s.port || 5432), user: decodeURIComponent(s.username),
      password: decodeURIComponent(s.password), database: s.pathname.slice(1), tls: plain ? {} : { trustCertificate: true },
    };
    const session = await PostgresSession.open(creds, dialer);
    try {
      expect((await session.tables()).length).toBeGreaterThan(0);
      const dest = await target.pool.connect();
      try {
        await expect(session.copyTable('left_behind', dest)).rejects.toMatchObject({ code: 'unreachable' });
      } finally {
        dest.release();
      }
      const dump = await session.dumpSchema(16).catch((e) => e);
      expect(dump).toMatchObject({ code: 'not_allowed' });
    } finally {
      await session.close();
    }
  }, 60_000);

  it('never reads the source without verified TLS unless the user trusts the certificate', async () => {
    const { svc } = service();
    // The production dialer's TLS (no plain fallback), and no "trust this certificate": a server without TLS, or
    // with a self-signed certificate, is refused with the fixed TLS message.
    (svc as any).dialer = new LoopbackDialer(false);
    const { trustCertificate: _t, ...strict } = input() as ReturnType<typeof input> & { trustCertificate?: boolean };
    // A certificate that does not verify reads like every other failure before sign-in.
    await expect(svc.validate(strict, 'user-1')).rejects.toThrow(/^Could not connect to the server\. Check the address/);
  }, 60_000);

  it('picks the pg_dump by the source version, refuses a source newer than every client, and names refused statements', async () => {
    const real = await localPgDumpMajor();
    const { rows } = await source.pool.query(`select current_setting('server_version_num')::int / 10000 as major`);
    const major = Number(rows[0].major);
    expect(real).not.toBeNull();

    // Only a client older than the server: refused before anything starts, with the range named.
    const old = service();
    (old.svc as any).pgDumps = async () => [{ major: major - 1, bin: 'pg_dump' }];
    await expect(old.svc.validate(input(), 'user-1')).rejects.toThrow(
      `The source runs PostgreSQL ${major}; this server can copy from PostgreSQL 12 to ${major - 1}.`,
    );

    // Two clients: the oldest one at least as new as the server runs; the newer one (a path that does not exist)
    // would fail the schema copy if it were picked.
    const dest = await freshDatabase(url!, 'mig_pg_target_pick_test');
    try {
      const { svc, queue } = service(dest);
      (svc as any).pgDumps = async () => [{ major: real!, bin: 'pg_dump' }, { major: 99, bin: '/nonexistent/pg_dump' }];
      const used: Array<{ bin?: string; client: number | null }> = [];
      const dumper = testDumper(plain);
      (svc as any).sourceOptions = {
        dumpSchema: async (t: any, o: any) => {
          used.push({ bin: o.bin, client: o.clientMajor ? await o.clientMajor() : null });
          const r = await dumper(t, o);
          // A statement the project's server cannot run, as one from a newer server would be.
          return r.sql
            ? { ...r, sql: `${r.sql}\nCREATE VIEW public.needs_newer_server AS\n SELECT feature_of_a_newer_server() AS x;\n` }
            : r;
        },
      };
      // The project's server as an older one: the run warns in plain words.
      (svc as any).targetMajor = async () => major - 1;
      await svc.start({ ...input(), name: 'pick', tables: ['public.customers'] }, 'user-1');
      const result = await svc.process(jobOf(queue), () => false);
      expect(used).toEqual([{ bin: 'pg_dump', client: real }]);
      expect(result.database.failedTables).toEqual([]);
      expect(result.database.rows).toBe(200);
      expect(result.notMigrated).toEqual(
        expect.arrayContaining([{ kind: 'view', name: 'needs_newer_server', count: 1, reason: REFUSED_BY_PROJECT }]),
      );
      expect(result.warnings.join(' ')).toContain(`newer than the PostgreSQL ${major - 1} of your new project`);
    } finally {
      await dest.drop();
    }
  }, 120_000);

  it('meters what the source sends but not the COPY: a table larger than the answer limit still copies whole', async () => {
    await source.pool.query(`create table wide_rows as select g as id, repeat(md5(g::text), 40) as v from generate_series(1, 3000) g`);
    const dest = await target.pool.connect();
    const s = new URL(source.url);
    const creds = {
      host: s.hostname, port: Number(s.port || 5432), user: decodeURIComponent(s.username),
      password: decodeURIComponent(s.password), database: s.pathname.slice(1), tls: plain ? {} : { trustCertificate: true },
    };
    // About 4 MB of rows through a session whose answers may not pass 1 MB and whose messages may not pass 64 KB.
    const session = await PostgresSession.open(creds, new LoopbackDialer(plain), { maxResponseBytes: 1024 * 1024, maxMessageBytes: 64 * 1024 });
    try {
      await dest.query('create table if not exists public.wide_rows (id int, v text)');
      const res = await session.copyTable('wide_rows', dest);
      expect(res.rows).toBe(3000);
      expect(res.bytes).toBeGreaterThan(3 * 1024 * 1024);
      // The session stays usable after the COPY hands the socket back.
      expect(await session.count('public.wide_rows')).toEqual({ count: 3000, method: 'exact' });
      // A plain query whose answer passes the limit is refused.
      await expect(session.rows('public.wide_rows')[Symbol.asyncIterator]().next()).rejects.toThrow('The source sent more data than allowed.');
    } finally {
      await session.close();
      await dest.query('DROP TABLE IF EXISTS public.wide_rows').catch(() => undefined);
      dest.release();
      await source.pool.query('DROP TABLE IF EXISTS wide_rows');
    }
  }, 60_000);

  it('serves the shared source contract on the snapshot: introspect, exact count, rows in batches with resume', async () => {
    const s = new URL(source.url);
    const creds = {
      host: s.hostname, port: Number(s.port || 5432), user: decodeURIComponent(s.username),
      password: decodeURIComponent(s.password), database: s.pathname.slice(1), tls: plain ? {} : { trustCertificate: true },
    };
    const session = await PostgresSession.open(creds, new LoopbackDialer(plain));
    try {
      const catalog = await session.introspect();
      expect(catalog.units.map((u) => u.name).sort()).toEqual(['public.customers', 'public.events', 'public.left_behind', 'public.orders']);
      expect(catalog.units.every((u) => u.namespace === 'public' && u.kind === 'table')).toBe(true);
      expect(catalog.notMigrated).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'schema', name: 'other' })]));

      expect(await session.count('public.orders')).toEqual({ count: 500, method: 'exact' });
      // A partitioned table counts its partitions' rows.
      expect(await session.count('public.events')).toEqual({ count: 100, method: 'exact' });
      expect(await session.count('public.not_there')).toEqual({ count: null, method: 'unavailable' });

      const all: any[] = [];
      for await (const batch of session.rows('public.orders')) all.push(batch);
      expect(all.map((b) => b.records.length)).toEqual([500]);
      expect(all[0].cursor).toBe(500);
      // Resume after 450 rows: the last 50.
      const rest: any[] = [];
      for await (const batch of session.rows('public.orders', 450)) rest.push(...batch.records);
      expect(rest).toHaveLength(50);
      expect(new Set([...all[0].records.slice(450), ...rest].map((r: any) => String(r.id))).size).toBe(50);

      // A reader that stops early leaves the session usable.
      for await (const _ of session.rows('public.customers')) break;
      expect(await session.count('public.customers')).toEqual({ count: 200, method: 'exact' });
    } finally {
      await session.close();
    }
  }, 60_000);
});
