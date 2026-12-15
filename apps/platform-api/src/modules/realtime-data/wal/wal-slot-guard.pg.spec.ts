/**
 * The slot guard against a real Postgres (wal_level=logical). Skipped unless WAL_PG_TEST_URL is set; see
 * wal-stream.pg.spec.ts. Run the pg specs with --runInBand: the guard sees (and drops) every bf_rt_ slot
 * of the server, including those of a pg spec running beside it. The test database doubles as the platform database (a minimal `projects` table).
 */
import { Client } from 'pg';
import type { ChangeSink } from './change-sink';
import type { ReplicationTarget } from './replication-connection';
import { WalGatesService } from './wal-gates.service';
import { WalSlotGuardService } from './wal-slot-guard.service';
import { WalStream } from './wal-stream';
import { walSlotName, WAL_PUBLICATION } from './wal.constants';

const URL_ = process.env.WAL_PG_TEST_URL;
const d = URL_ ? describe : describe.skip;
const MB = 1024 ** 2;

function target(database: string): ReplicationTarget {
  const u = new URL(URL_!);
  return { host: u.hostname, port: Number(u.port || 5432), user: decodeURIComponent(u.username), password: decodeURIComponent(u.password), database };
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

d('WalSlotGuardService on a real Postgres', () => {
  jest.setTimeout(60_000);
  const db = `walg_${Date.now().toString(36)}`;
  const projectId = 'abcdef01-2345-6789-abcd-ef0123456789';
  let admin: Client;
  let c: Client;
  let guard: WalSlotGuardService;
  const alerts = { raise: jest.fn(), resolve: jest.fn() };

  beforeAll(async () => {
    admin = new Client(target('postgres'));
    await admin.connect();
    await admin.query(`CREATE DATABASE ${db}`);
    c = new Client(target(db));
    await c.connect();
    await c.query(`
      CREATE TABLE projects (id text PRIMARY KEY, status text, modules jsonb);
      INSERT INTO projects VALUES ('${projectId}', 'ACTIVE', '{"realtime_wal": true}');
      CREATE TABLE public.filler (id serial PRIMARY KEY, pad text);
      CREATE PUBLICATION ${WAL_PUBLICATION} FOR TABLE public.filler;
    `);
    const u = target('postgres');
    const config = {
      get: (k: string) =>
        ({
          'database.host': u.host,
          'database.port': u.port,
          'database.user': u.user,
          'database.password': u.password,
          'realtimeWal.mode': 'inline',
          'realtimeWal.slotSoftBytes': 4 * MB,
          'realtimeWal.slotHardBytes': 16 * MB,
        } as any)[k],
    } as any;
    const prisma = { $queryRawUnsafe: async (q: string, ...p: unknown[]) => (await c.query(q, p.length ? p : undefined)).rows } as any;
    const gates = new WalGatesService(config, prisma, { all: async () => ({ realtime_wal: true }) } as any, { can: async () => true } as any, undefined);
    guard = new WalSlotGuardService(config, prisma, gates, undefined, alerts as any, undefined);
  });

  afterAll(async () => {
    await c?.end().catch(() => undefined);
    await admin.query(`SELECT pg_terminate_backend(active_pid) FROM pg_replication_slots WHERE database = $1 AND active_pid IS NOT NULL`, [db]).catch(() => undefined);
    await wait(300);
    await admin.query(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
    await admin.end();
  });

  const oldestSegment = async () => (await admin.query(`SELECT min(name) AS n FROM pg_ls_waldir() WHERE name ~ '^[0-9A-F]{24}$'`)).rows[0].n as string;

  it('a stalled consumer is left alone below the soft limit, then dropped at the hard limit; WAL is released by Postgres', async () => {
    // A sink that never finishes: nothing is acknowledged, the slot holds WAL.
    const stalled: ChangeSink = { name: 'stalled', handle: () => new Promise(() => undefined) };
    const s = new WalStream({ projectId, target: target(db), slot: walSlotName(projectId), publications: [WAL_PUBLICATION], temporary: false, sinks: [stalled], logger: { log: () => undefined, warn: () => undefined } });
    await s.start();
    await c.query(`INSERT INTO public.filler (pad) VALUES ('first')`);
    await wait(300);
    const calm = await guard.run();
    expect(calm!.drop).toEqual([]);

    const before = await oldestSegment();
    // About 40 MB of WAL that the slot may not release.
    for (let i = 0; i < 4; i++) await c.query(`INSERT INTO public.filler (pad) SELECT repeat(md5(g::text), 32) FROM generate_series(1, 10000) g`);
    await admin.query('SELECT pg_switch_wal()');
    const decision = await guard.run();
    expect(decision!.drop).toEqual([expect.objectContaining({ slot: walSlotName(projectId), reason: 'hard_limit' })]);
    expect(alerts.raise).toHaveBeenCalledWith(expect.objectContaining({ kind: 'wal_slot_dropped' }));
    const gone = await admin.query(`SELECT 1 FROM pg_replication_slots WHERE slot_name = $1`, [walSlotName(projectId)]);
    expect(gone.rowCount).toBe(0);
    await wait(300);
    expect(['failed', 'stopped']).toContain(s.state);

    // We removed no file: Postgres recycles the WAL the slot held at its next checkpoint.
    await admin.query('CHECKPOINT');
    await admin.query('SELECT pg_switch_wal()');
    await admin.query('CHECKPOINT');
    expect((await oldestSegment()) > before).toBe(true);
    await s.stop();
  });

  it('an orphan slot (no project) is swept once it is old enough', async () => {
    const orphan = 'bf_rt_00000000000000000000000000000000';
    await c.query(`SELECT pg_create_logical_replication_slot($1, 'pgoutput')`, [orphan]);
    const first = await guard.run();
    expect(first!.drop.find((x) => x.slot === orphan)).toBeUndefined();
    // Pretend it has been seen for 10 minutes.
    (guard as any).orphanSince.set(orphan, Date.now() - 10 * 60_000);
    const second = await guard.run();
    expect(second!.drop).toEqual(expect.arrayContaining([expect.objectContaining({ slot: orphan, reason: 'orphan' })]));
    const left = await admin.query(`SELECT 1 FROM pg_replication_slots WHERE slot_name = $1`, [orphan]);
    expect(left.rowCount).toBe(0);
  });
});
