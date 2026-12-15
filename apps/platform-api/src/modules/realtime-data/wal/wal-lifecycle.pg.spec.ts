/**
 * Publications and lifecycle on a real Postgres (wal_level=logical). Skipped unless WAL_PG_TEST_URL is set;
 * see wal-stream.pg.spec.ts. The dump check also needs WAL_PG_DOCKER (the container name), so pg_dump runs
 * at the server's own version.
 */
import { execFile } from 'child_process';
import { promisify } from 'util';
import { Client } from 'pg';
import type { ReplicationTarget } from './replication-connection';
import { WalGatesService } from './wal-gates.service';
import { WalLifecycleService } from './wal-lifecycle.service';
import { WalPublicationService } from './wal-publication.service';
import { WalStream } from './wal-stream';
import { walSlotName, WAL_PUBLICATION, WAL_PUBLICATION_INSERT_ONLY } from './wal.constants';

const URL_ = process.env.WAL_PG_TEST_URL;
const d = URL_ ? describe : describe.skip;
const run = promisify(execFile);

function target(database: string): ReplicationTarget {
  const u = new URL(URL_!);
  return { host: u.hostname, port: Number(u.port || 5432), user: decodeURIComponent(u.username), password: decodeURIComponent(u.password), database };
}

const logger = { log: () => undefined, warn: () => undefined };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

d('publications and lifecycle on a real Postgres', () => {
  jest.setTimeout(30_000);
  const stamp = Date.now().toString(36);
  const db = `wall_${stamp}`;
  const role = `wall_owner_${stamp}`;
  let admin: Client;
  let c: Client;
  let owner: Client;
  let pubs: WalPublicationService;
  let lifecycle: WalLifecycleService;

  beforeAll(async () => {
    admin = new Client(target('postgres'));
    await admin.connect();
    await admin.query(`CREATE ROLE ${role} LOGIN PASSWORD 'owner'`);
    await admin.query(`CREATE DATABASE ${db} OWNER ${role}`);
    owner = new Client({ ...target(db), user: role, password: 'owner' });
    await owner.connect();
    await owner.query(`
      CREATE TABLE public.orders (id int PRIMARY KEY, v text);
      CREATE TABLE public.log (at timestamptz DEFAULT now(), msg text);
      CREATE SCHEMA nosql;
      CREATE TABLE nosql.posts (id int PRIMARY KEY, data jsonb);
      INSERT INTO public.orders VALUES (1, 'a');
      INSERT INTO public.log (msg) VALUES ('x');
    `);
    c = new Client(target(db));
    await c.connect();
    const u = target('postgres');
    const config = {
      get: (k: string) =>
        ({ 'database.host': u.host, 'database.port': u.port, 'database.user': u.user, 'database.password': u.password, 'realtimeWal.mode': 'inline' } as any)[k],
    } as any;
    const gates = new WalGatesService(config, {} as any, {} as any, {} as any, undefined);
    pubs = new WalPublicationService(config, {} as any, gates);
    lifecycle = new WalLifecycleService(config, gates);
  });

  afterAll(async () => {
    await owner?.end().catch(() => undefined);
    await c?.end().catch(() => undefined);
    for (const name of [db, `${db}_renamed`]) {
      await admin.query(`SELECT pg_terminate_backend(active_pid) FROM pg_replication_slots WHERE database = $1 AND active_pid IS NOT NULL`, [name]).catch(() => undefined);
    }
    await wait(300);
    for (const name of [db, `${db}_renamed`]) {
      const slots = await admin.query(`SELECT slot_name FROM pg_replication_slots WHERE database = $1`, [name]);
      for (const s of slots.rows) {
        const x = new Client(target(name));
        await x.connect();
        await x.query('SELECT pg_drop_replication_slot($1)', [s.slot_name]).catch(() => undefined);
        await x.end();
      }
      await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    }
    await admin.query(`DROP ROLE IF EXISTS ${role}`);
    await admin.end();
  });

  const members = async (pub: string) =>
    (await c.query(`SELECT schemaname || '.' || tablename AS q FROM pg_publication_tables WHERE pubname = $1 ORDER BY 1`, [pub])).rows.map((r) => r.q);

  it('reconcile creates both publications, lists tables explicitly, and is idempotent', async () => {
    const bound = [
      { schema: 'public', name: 'orders' },
      { schema: 'public', name: 'log' },
      { schema: 'nosql', name: 'posts' },
    ];
    const plan = await pubs.reconcileWith(c, bound);
    expect(plan).toEqual({ full: ['nosql.posts', 'public.orders'], insertOnly: ['public.log'], missing: [] });
    await pubs.reconcileWith(c, bound);
    expect(await members(WAL_PUBLICATION)).toEqual(['nosql.posts', 'public.orders']);
    expect(await members(WAL_PUBLICATION_INSERT_ONLY)).toEqual(['public.log']);
    const p = await c.query(`SELECT pubname, puballtables, pubinsert, pubupdate, pubdelete, r.rolsuper FROM pg_publication JOIN pg_roles r ON r.oid = pubowner ORDER BY 1`);
    expect(p.rows).toEqual([
      { pubname: WAL_PUBLICATION, puballtables: false, pubinsert: true, pubupdate: true, pubdelete: true, rolsuper: true },
      { pubname: WAL_PUBLICATION_INSERT_ONLY, puballtables: false, pubinsert: true, pubupdate: false, pubdelete: false, rolsuper: true },
    ]);
  });

  it('the key-less table still accepts the customer UPDATE and DELETE', async () => {
    await expect(owner.query(`UPDATE public.log SET msg = 'y'`)).resolves.toBeTruthy();
    await expect(owner.query(`DELETE FROM public.log WHERE msg = 'nothing'`)).resolves.toBeTruthy();
  });

  it('a table that loses its key moves to the insert-only publication on the next reconcile', async () => {
    await owner.query(`ALTER TABLE public.orders DROP CONSTRAINT orders_pkey`);
    // The window the 60 s reconcile closes (R1): Postgres refuses the UPDATE meanwhile.
    await expect(owner.query(`UPDATE public.orders SET v = 'b'`)).rejects.toMatchObject({ code: '55000' });
    await pubs.reconcileWith(c, [{ schema: 'public', name: 'orders' }, { schema: 'public', name: 'log' }, { schema: 'nosql', name: 'posts' }]);
    expect(await members(WAL_PUBLICATION_INSERT_ONLY)).toEqual(['public.log', 'public.orders']);
    await expect(owner.query(`UPDATE public.orders SET v = 'b'`)).resolves.toBeTruthy();
    await owner.query(`ALTER TABLE public.orders ADD PRIMARY KEY (id)`);
    await pubs.reconcileWith(c, [{ schema: 'public', name: 'orders' }]);
    expect(await members(WAL_PUBLICATION)).toEqual(['public.orders']);
    expect(await members(WAL_PUBLICATION_INSERT_ONLY)).toEqual([]);
  });

  it('the project login cannot drop or change the publications', async () => {
    await expect(owner.query(`DROP PUBLICATION ${WAL_PUBLICATION}`)).rejects.toMatchObject({ code: '42501' });
    await expect(owner.query(`ALTER PUBLICATION ${WAL_PUBLICATION} ADD TABLE public.log`)).rejects.toMatchObject({ code: '42501' });
  });

  it('dumps with --no-publications carry no publication', async () => {
    const container = process.env.WAL_PG_DOCKER;
    if (!container) return;
    const u = target(db);
    const base = ['exec', container, 'pg_dump', '-U', u.user, '-d', db, '--schema-only'];
    const withPubs = (await run('docker', base)).stdout;
    expect(withPubs).toContain(`CREATE PUBLICATION ${WAL_PUBLICATION}`);
    const without = (await run('docker', [...base, '--no-publications'])).stdout;
    expect(without).not.toContain('PUBLICATION');
  });

  it('RENAME with a stream open fails until our slot is dropped; then it succeeds', async () => {
    const projectId = '11111111-2222-3333-4444-555555555555';
    const s = new WalStream({ projectId, target: target(db), slot: walSlotName(projectId), publications: [WAL_PUBLICATION], temporary: false, sinks: [], logger });
    await s.start();
    await owner.end();
    await c.end();
    await admin.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND backend_type = 'client backend' AND pid <> pg_backend_pid()`, [db]);
    await expect(admin.query(`ALTER DATABASE ${db} RENAME TO ${db}_renamed`)).rejects.toMatchObject({ code: '55006' });
    expect(await lifecycle.beforeDatabaseGone(admin, db)).toEqual([walSlotName(projectId)]);
    await admin.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`, [db]);
    await wait(200);
    await expect(admin.query(`ALTER DATABASE ${db} RENAME TO ${db}_renamed`)).resolves.toBeTruthy();
    await s.stop();
    const left = await admin.query(`SELECT 1 FROM pg_replication_slots WHERE slot_name = $1`, [walSlotName(projectId)]);
    expect(left.rowCount).toBe(0);
  });

  it('DROP DATABASE refuses while a stream reads it; after beforeDatabaseGone it succeeds (an idle slot goes with the database)', async () => {
    const name = `${db}_renamed`;
    const projectId = '99999999-2222-3333-4444-555555555555';
    const s = new WalStream({ projectId, target: target(name), slot: walSlotName(projectId), publications: [WAL_PUBLICATION], temporary: false, sinks: [], logger });
    await s.start();
    await expect(admin.query(`DROP DATABASE ${name}`)).rejects.toMatchObject({ code: '55006', message: expect.stringContaining('active logical replication slot') });
    expect(await lifecycle.beforeDatabaseGone(admin, name)).toEqual([walSlotName(projectId)]);
    await s.stop();
    await expect(admin.query(`DROP DATABASE ${name}`)).resolves.toBeTruthy();
  });
});
