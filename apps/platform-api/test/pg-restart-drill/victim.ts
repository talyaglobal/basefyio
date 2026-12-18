/**
 * The process under test for run.ts (forked by it, never run by hand). It holds what an API pod holds
 * when PostgreSQL goes away: idle pooled connections as project roles, an idle admin pool, a pool
 * built from a connection string (Drizzle's shape), a client checked out of a pool and idle between
 * queries, a long-lived standalone Client, a query in flight, and the WAL decoder with one live
 * stream. All of it uses the API's own code paths (platformPgSsl, WalDecoderService, WalStream,
 * ReplicationConnection); the guard is loaded exactly as main.ts loads it, when the file exists.
 */
import { existsSync } from 'fs';
import { join } from 'path';

const GUARD_FILE = join(__dirname, '..', '..', 'src', 'common', 'pg', 'install-pg-idle-error-guard.ts');
const GUARD = existsSync(GUARD_FILE);
// eslint-disable-next-line @typescript-eslint/no-var-requires
if (GUARD) require(GUARD_FILE);

import { Client, Pool, PoolClient } from 'pg';
import { platformPgConnectionString, platformPgSsl } from '../../src/common/pg/pg-ssl';
import { WalDecoderService } from '../../src/modules/realtime-data/wal/wal-decoder.service';
import type { ChangeSink, CommittedTransaction } from '../../src/modules/realtime-data/wal/change-sink';

const PORT = Number(process.env.DRILL_PORT);
const SUPER_PW = process.env.DRILL_SUPER_PW!;
const HOST = 'localhost';
const PROJECT_ID = '0d1c2b3a-0000-4000-8000-00000000d211';
const ssl = platformPgSsl(HOST);
if (!ssl) throw new Error('drill expects POSTGRES_TLS_MODE=require and POSTGRES_HOST=localhost');

const send = (m: unknown) => process.send?.(m);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ── what a pod holds ────────────────────────────────────────────────
const pools: Record<string, { pool: Pool; max: number }> = {
  'project-a (kb_user_a)': {
    pool: new Pool({ host: HOST, port: PORT, user: 'kb_user_a', password: 'pw_a', database: 'kb_proj_a', ssl, max: 3 }),
    max: 3,
  },
  'project-b (kb_user_b)': {
    pool: new Pool({ host: HOST, port: PORT, user: 'kb_user_b', password: 'pw_b', database: 'kb_proj_b', ssl, max: 3 }),
    max: 3,
  },
  'admin (postgres)': {
    pool: new Pool({ host: HOST, port: PORT, user: 'postgres', password: SUPER_PW, database: 'postgres', ssl, max: 2 }),
    max: 2,
  },
  'drizzle-style (connectionString)': {
    pool: new Pool({ ...platformPgConnectionString(`postgres://postgres:${SUPER_PW}@${HOST}:${PORT}/postgres`), max: 2 }),
    max: 2,
  },
  'checked-out client pool': {
    pool: new Pool({ host: HOST, port: PORT, user: 'kb_user_a', password: 'pw_a', database: 'kb_proj_a', ssl, max: 1 }),
    max: 0,
  },
};
const inflightPool = new Pool({ host: HOST, port: PORT, user: 'kb_user_b', password: 'pw_b', database: 'kb_proj_b', ssl, max: 1 });

let held: PoolClient | null = null;
let longClient: Client | null = null;
let inflight: { settled: string | null } | null = null;

// ── WAL decoder with in-memory stand-ins for Prisma, Redis and the gates ──
const changes: string[] = [];
class Capture implements ChangeSink {
  readonly name = 'drill-capture';
  async handle(tx: CommittedTransaction): Promise<void> {
    for (const c of tx.changes) {
      const v = c.op === 'insert' ? c.new[1] : undefined;
      if (v?.kind === 'text') changes.push(v.value);
    }
  }
}
class DrillDecoder extends WalDecoderService {
  protected sinksFor(): ChangeSink[] {
    return [new Capture()];
  }
}
const admin = pools['admin (postgres)'].pool;
const decoder = new DrillDecoder(
  {
    get: (k: string) =>
      ({ 'database.host': HOST, 'database.port': PORT, 'database.user': 'postgres', 'database.password': SUPER_PW, 'realtimeWal.maxStreams': 4 } as Record<string, unknown>)[k],
  } as any,
  {
    project: {
      // Like Prisma, this fails while the server is down (the decoder's tick catches it).
      findMany: async () => {
        await admin.query('SELECT 1');
        return [{ id: PROJECT_ID, dbName: 'kb_proj_a', modules: { realtime_wal: true } }];
      },
      findFirst: async () => ({ dbHost: HOST, dbPort: PORT, dbUser: 'kb_user_a', dbPassword: 'pw_a' }),
    },
    $queryRawUnsafe: async () => [{ max_slot_wal_keep_size: '64MB' }],
  } as any,
  { mode: 'inline', modeOn: () => true, platformBlockedBy: async () => null } as any,
  { markLive: async () => undefined, clearLive: async () => undefined } as any,
  {} as any,
  {} as any,
  { can: async () => true } as any,
  { isReady: () => true, getClient: () => ({ eval: async () => 1 }), get: async () => null } as any,
);

const walState = () => decoder.status()[0]?.state ?? 'none';

async function until(fn: () => Promise<boolean> | boolean, ms: number, step = 100): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      if (await fn()) return true;
    } catch {
      /* not yet */
    }
    await wait(step);
  }
  return false;
}

async function prepare(): Promise<Record<string, unknown>> {
  // Fill every pool with idle connections.
  for (const { pool, max } of Object.values(pools)) {
    await Promise.all(Array.from({ length: max }, () => pool.query('SELECT pg_sleep(0.05)')));
  }
  const tls = await pools['project-a (kb_user_a)'].pool.query('SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()');
  held = await pools['checked-out client pool'].pool.connect();
  await held.query('SELECT 1'); // used once, then idle while checked out
  longClient = new Client({ host: HOST, port: PORT, user: 'postgres', password: SUPER_PW, database: 'postgres', ssl });
  await longClient.connect();
  const state = { settled: null as string | null };
  inflight = state;
  inflightPool
    .query('SELECT pg_sleep(600)')
    .then(() => (state.settled = 'resolved (unexpected)'))
    .catch((e: any) => (state.settled = `rejected: ${e?.code ?? ''} ${e?.message ?? e}`.trim()));
  const running = await until(
    async () => (await admin.query(`SELECT 1 FROM pg_stat_activity WHERE state = 'active' AND query = 'SELECT pg_sleep(600)'`)).rowCount === 1,
    10_000,
  );
  if (!running) throw new Error('the in-flight query did not start');
  const live = await until(() => walState() === 'live', 60_000, 200);
  const marker = `before-${Date.now()}`;
  await pools['project-a (kb_user_a)'].pool.query('INSERT INTO public.items(note) VALUES ($1)', [marker]);
  const walOk = await until(() => changes.includes(marker), 15_000);
  return {
    guard: GUARD,
    tls: tls.rows[0]?.ssl === true,
    idle: Object.fromEntries(Object.entries(pools).map(([n, p]) => [n, p.pool.idleCount])),
    wal: live && walOk ? 'live, change delivered' : `NOT live (${walState()})`,
  };
}

async function recover(t0: number): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  // The idle client that was checked out: its owner sees an error on the next query and releases it.
  const heldResult = await held!
    .query('SELECT 1')
    .then(() => 'query worked (connection survived)')
    .catch((e: any) => `query rejected: ${e?.code ?? ''} ${e?.message}`.trim());
  held!.release(true);
  held = null;
  out['checked-out client, next query'] = heldResult;
  out['long-lived Client, next query'] = await longClient!
    .query('SELECT 1')
    .then(() => 'worked')
    .catch((e: any) => `rejected: ${e?.message}`);
  await longClient!.end().catch(() => undefined);
  await until(() => inflight?.settled != null, 30_000);
  out['query in flight'] = inflight?.settled ?? 'still pending after 30 s';

  const per: Record<string, string> = {};
  await Promise.all(
    Object.entries(pools).map(async ([name, { pool }]) => {
      let failed = 0;
      const ok = await until(async () => {
        try {
          return (await pool.query('SELECT 1 AS ok')).rows[0].ok === 1;
        } catch (e) {
          failed++;
          throw e;
        }
      }, 120_000, 250);
      per[name] = ok ? `${((Date.now() - t0) / 1000).toFixed(1)} s, ${failed} failed attempt(s) first` : 'FAILED within 120 s';
    }),
  );
  out['next query OK after'] = per;

  const marker = `after-${Date.now()}`;
  await until(async () => {
    await pools['project-a (kb_user_a)'].pool.query('INSERT INTO public.items(note) VALUES ($1)', [marker]);
    return true;
  }, 60_000, 250);
  const walOk = await until(() => changes.includes(marker), 180_000, 200);
  out['WAL stream delivers again after'] = walOk ? `${((Date.now() - t0) / 1000).toFixed(1)} s` : `NO (state ${walState()})`;
  return out;
}

process.on('message', async (m: any) => {
  try {
    if (m.cmd === 'prepare') send({ ok: true, cmd: 'prepare', result: await prepare() });
    else if (m.cmd === 'recover') send({ ok: true, cmd: 'recover', result: await recover(m.t0) });
    else if (m.cmd === 'stop') {
      await decoder.onModuleDestroy();
      for (const { pool } of Object.values(pools)) await pool.end().catch(() => undefined);
      await inflightPool.end().catch(() => undefined);
      send({ ok: true, cmd: 'stop' });
      process.exit(0);
    }
  } catch (e: any) {
    send({ ok: false, cmd: m.cmd, error: e?.message ?? String(e) });
  }
});

decoder.onApplicationBootstrap();
send({ ready: true, guard: GUARD });
