/**
 * Real Postgres (wal_level=logical) checks of the log stream. Skipped unless WAL_PG_TEST_URL names a
 * superuser connection to a disposable server, e.g.
 *
 *   docker run -d --name bf-wal-rig -e POSTGRES_PASSWORD=rig -p 55432:5432 pgvector/pgvector:pg16 \
 *     -c wal_level=logical -c max_slot_wal_keep_size=64MB
 *   WAL_PG_TEST_URL=postgres://postgres:rig@localhost:55432/postgres npx jest --runInBand "wal/.*pg"
 *
 * Never point it at production: it creates and drops databases.
 */
import { Client, Pool } from 'pg';
import type { ChangeSink, CommittedTransaction } from './change-sink';
import { parsersForProject } from './pg-value-codec';
import type { ReplicationTarget } from './replication-connection';
import { mapTransaction } from './wal-event-mapper';
import { WalStream } from './wal-stream';
import { walSlotName, WAL_PUBLICATION, WAL_PUBLICATION_INSERT_ONLY } from './wal.constants';

const URL_ = process.env.WAL_PG_TEST_URL;
const d = URL_ ? describe : describe.skip;

function target(database: string): ReplicationTarget {
  const u = new URL(URL_!);
  return { host: u.hostname, port: Number(u.port || 5432), user: decodeURIComponent(u.username), password: decodeURIComponent(u.password), database };
}

const logger = { log: () => undefined, warn: () => undefined, debug: () => undefined };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(fn: () => boolean, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error('timed out');
    await wait(50);
  }
}

class Capture implements ChangeSink {
  readonly name = 'capture';
  txs: CommittedTransaction[] = [];
  gaps: string[] = [];
  async handle(tx: CommittedTransaction) {
    this.txs.push(tx);
  }
  gap(_p: string, reason: string) {
    this.gaps.push(reason);
  }
  changes() {
    return this.txs.flatMap((t) => t.changes);
  }
}

d('WalStream on a real Postgres', () => {
  jest.setTimeout(30_000);
  const db = `walt_${Date.now().toString(36)}`;
  const projectId = `0000aaaa-bbbb-cccc-dddd-${Date.now().toString(16).padStart(12, '0').slice(-12)}`;
  let admin: Client;
  let pool: Pool;

  beforeAll(async () => {
    admin = new Client(target('postgres'));
    await admin.connect();
    await admin.query(`CREATE DATABASE ${db}`);
    pool = new Pool({ ...target(db), max: 3 });
    await pool.query(`
      CREATE TABLE public.orders (id bigint PRIMARY KEY, note text, amount numeric(10,2), at timestamptz, tags text[], meta jsonb, big text);
      CREATE TABLE public.keyless (a int, b text);
      CREATE SCHEMA nosql;
      CREATE TABLE nosql.posts (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), data jsonb);
      CREATE PUBLICATION ${WAL_PUBLICATION} FOR TABLE public.orders, nosql.posts WITH (publish = 'insert, update, delete, truncate');
      CREATE PUBLICATION ${WAL_PUBLICATION_INSERT_ONLY} FOR TABLE public.keyless WITH (publish = 'insert');
    `);
  });

  afterAll(async () => {
    await pool?.end();
    await admin.query(`SELECT pg_terminate_backend(active_pid) FROM pg_replication_slots WHERE database = $1 AND active_pid IS NOT NULL`, [db]).catch(() => undefined);
    await wait(300);
    const slots = await admin.query(`SELECT slot_name FROM pg_replication_slots WHERE database = $1`, [db]);
    for (const s of slots.rows) {
      const c = new Client(target(db));
      await c.connect();
      await c.query('SELECT pg_drop_replication_slot($1)', [s.slot_name]).catch(() => undefined);
      await c.end();
    }
    await admin.query(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
    await admin.end();
  });

  it('R1 pinned: a key-less table in a publication that publishes updates rejects UPDATE; insert-only does not', async () => {
    await pool.query(`CREATE PUBLICATION r1_probe FOR TABLE public.keyless`);
    await pool.query(`INSERT INTO public.keyless VALUES (1, 'a')`);
    await expect(pool.query(`UPDATE public.keyless SET b = 'b'`)).rejects.toMatchObject({
      code: '55000',
      message: expect.stringContaining('does not have a replica identity and publishes updates'),
    });
    await pool.query(`DROP PUBLICATION r1_probe`);
    await expect(pool.query(`UPDATE public.keyless SET b = 'b'`)).resolves.toBeTruthy();
    await expect(pool.query(`DELETE FROM public.keyless`)).resolves.toBeTruthy();
  });

  it('streams committed INSERT/UPDATE/DELETE in commit order, decoded exactly like an API read, and acknowledges', async () => {
    const cap = new Capture();
    const slot = walSlotName(projectId);
    const s = new WalStream({ projectId, target: target(db), slot, publications: [WAL_PUBLICATION, WAL_PUBLICATION_INSERT_ONLY], temporary: false, sinks: [cap], logger, statusIntervalMs: 200 });
    await s.start();
    try {
      expect(s.state).toBe('live');
      expect(cap.gaps).toEqual(['slot_created']);

      await pool.query(`INSERT INTO public.orders VALUES (1, 'çay ✓', 12.50, '2026-12-15 10:00:00+00', '{a,"b c"}', '{"k":[1,2]}', NULL)`);
      await pool.query(`UPDATE public.orders SET note = 'two' WHERE id = 1`);
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(`INSERT INTO public.orders (id, note) VALUES (2, 'x'), (3, 'y')`);
        await client.query(`INSERT INTO public.keyless VALUES (7, 'k')`);
        await client.query(`INSERT INTO nosql.posts (data) VALUES ('{"t":1}')`);
        await client.query('ROLLBACK');
      } finally {
        client.release();
      }
      await pool.query(`INSERT INTO public.keyless VALUES (7, 'k')`);
      await pool.query(`DELETE FROM public.orders WHERE id = 1`);

      await until(() => cap.changes().length >= 4);
      await wait(200);
      const ops = cap.changes().map((c) => (c.op === 'truncate' ? 'truncate' : `${c.op}:${c.relation.name}`));
      expect(ops).toEqual(['insert:orders', 'update:orders', 'insert:keyless', 'delete:orders']);

      // Parity: the decoded row equals what the REST API's parsers make of the same row.
      const parsers = parsersForProject({});
      const [ins] = mapTransaction(cap.txs[0], { parsers }).events;
      await pool.query(`INSERT INTO public.orders VALUES (1, 'çay ✓', 12.50, '2026-12-15 10:00:00+00', '{a,"b c"}', '{"k":[1,2]}', NULL)`);
      const api = await pool.query({ text: 'SELECT * FROM public.orders WHERE id = 1', types: parsers as any });
      expect(JSON.stringify(ins.event.new)).toBe(JSON.stringify(api.rows[0]));
      const pgrst = parsersForProject({ restPostgrestTypes: true });
      const [ins2] = mapTransaction(cap.txs[0], { parsers: pgrst }).events;
      const api2 = await pool.query({ text: 'SELECT * FROM public.orders WHERE id = 1', types: pgrst as any });
      expect(JSON.stringify(ins2.event.new)).toBe(JSON.stringify(api2.rows[0]));

      const del = mapTransaction(cap.txs[3]).events[0].event;
      expect(del).toMatchObject({ type: 'DELETE', old: { id: 1 }, oldKeyOnly: true });

      // Acknowledged: the slot's confirmed position passed the last commit.
      const last = cap.txs[cap.txs.length - 1];
      await until(() => s.ackedLsn >= last.endLsn);
      await wait(500);
      const r = await admin.query(`SELECT confirmed_flush_lsn::text AS l FROM pg_replication_slots WHERE slot_name = $1`, [slot]);
      const [hi, lo] = r.rows[0].l.split('/');
      expect((BigInt(`0x${hi}`) << 32n) | BigInt(`0x${lo}`)).toBeGreaterThanOrEqual(last.endLsn);
    } finally {
      await s.stop();
    }
  });

  it('a persistent slot resumes after a stop without a gap; REPLICA IDENTITY FULL gives previous values', async () => {
    const slot = walSlotName(projectId);
    await pool.query(`ALTER TABLE public.orders REPLICA IDENTITY FULL`);
    await pool.query(`INSERT INTO public.orders (id, note) VALUES (10, 'while stopped')`);
    await pool.query(`UPDATE public.orders SET note = 'changed' WHERE id = 10`);
    const cap = new Capture();
    const s = new WalStream({ projectId, target: target(db), slot, publications: [WAL_PUBLICATION, WAL_PUBLICATION_INSERT_ONLY], temporary: false, sinks: [cap], logger });
    await s.start();
    try {
      expect(cap.gaps).toEqual([]);
      const evsNow = () => cap.txs.flatMap((t) => mapTransaction(t).events.map((e) => e.event));
      await until(() => evsNow().some((e) => (e.new as any)?.note === 'changed'));
      const evs = evsNow();
      const notes = evs.filter((e) => e.type !== 'DELETE').map((e) => (e.new as any).note);
      expect(notes.slice(-2)).toEqual(['while stopped', 'changed']);
      expect(evs[evs.length - 1].old).toMatchObject({ id: 10, note: 'while stopped' });
    } finally {
      await s.stop();
      await pool.query(`ALTER TABLE public.orders REPLICA IDENTITY DEFAULT`);
    }
  });

  it('a second reader on an active slot is refused', async () => {
    const slot = walSlotName(projectId);
    const a = new WalStream({ projectId, target: target(db), slot, publications: [WAL_PUBLICATION], temporary: false, sinks: [new Capture()], logger });
    await a.start();
    const b = new WalStream({ projectId, target: target(db), slot, publications: [WAL_PUBLICATION], temporary: false, sinks: [new Capture()], logger });
    try {
      await expect(b.start()).rejects.toThrow(/in use/);
    } finally {
      await a.stop();
    }
  });

  it('a large transaction is streamed in chunks (protocol 2), a rolled-back savepoint is left out, the cap holds', async () => {
    const cap = new Capture();
    const slot = `${walSlotName(projectId).slice(0, 50)}_big`;
    const s = new WalStream({
      projectId,
      target: target(db),
      slot,
      publications: [WAL_PUBLICATION],
      temporary: true,
      sinks: [cap],
      logger,
    });
    // 64 kB of decoding memory makes the server stream this transaction instead of spilling it.
    (s as any).opts.connectionFactory = undefined;
    const { ReplicationConnection } = await import('./replication-connection');
    (s as any).opts.connectionFactory = (t: ReplicationTarget, app: string) =>
      new ReplicationConnection(t, app, { wal_sender_timeout: '30s', logical_decoding_work_mem: '64kB' });
    await s.start();
    try {
      const c = await pool.connect();
      try {
        await c.query('BEGIN');
        await c.query(`INSERT INTO public.orders (id, note) SELECT g, repeat('x', 200) FROM generate_series(100, 1099) g`);
        await c.query('SAVEPOINT sp');
        await c.query(`INSERT INTO public.orders (id, note) VALUES (5000, 'rolled back')`);
        await c.query('ROLLBACK TO SAVEPOINT sp');
        await c.query(`INSERT INTO public.orders (id, note) SELECT g, repeat('y', 200) FROM generate_series(2000, 3499) g`);
        await c.query('COMMIT');
      } finally {
        c.release();
      }
      await until(() => cap.txs.length >= 1, 20_000);
      const tx = cap.txs[0];
      const ids = tx.changes.map((ch: any) => Number(ch.new[0].value));
      expect(ids).not.toContain(5000);
      expect(tx.changes).toHaveLength(2000);
      expect(Object.values(tx.dropped ?? {}).reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(500);
      const st = await admin.query(`SELECT stream_txns FROM pg_stat_replication_slots WHERE slot_name = $1`, [slot]);
      expect(Number(st.rows[0]?.stream_txns ?? 0)).toBeGreaterThan(0);
    } finally {
      await s.stop();
    }
    // Temporary: gone with the connection.
    await wait(300);
    const gone = await admin.query(`SELECT 1 FROM pg_replication_slots WHERE slot_name = $1`, [slot]);
    expect(gone.rowCount).toBe(0);
  });

  it('TRUNCATE arrives as one change for the table', async () => {
    const cap = new Capture();
    const slot = walSlotName(projectId);
    const s = new WalStream({ projectId, target: target(db), slot, publications: [WAL_PUBLICATION], temporary: false, sinks: [cap], logger });
    await s.start();
    try {
      await pool.query('TRUNCATE public.orders');
      await until(() => cap.changes().some((c) => c.op === 'truncate'), 10_000);
      const r = mapTransaction(cap.txs.find((t) => t.changes.some((c) => c.op === 'truncate'))!);
      expect(r.truncated).toEqual(['table:orders']);
    } finally {
      await s.stop();
    }
  });
});
