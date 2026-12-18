/**
 * Drill: does the API process survive PostgreSQL going away, and reconnect by itself?
 *
 *   cd apps/platform-api && npx ts-node --transpile-only test/pg-restart-drill/run.ts
 *
 * Starts its own PostgreSQL 16 container (TLS on, wal_level=logical) named bf-pgerr-drill on port
 * 55491, forks victim.ts with POSTGRES_TLS_MODE=require, and runs three disruptions against it:
 *   a) pg_terminate_backend on every other backend (FATAL 57P01, like a shutdown)
 *   b) docker restart (a clean server restart)
 *   c) docker kill + docker start (the server process is killed, then started again)
 *   d) network reset: the victim reaches the server through a TCP relay in this process, which
 *      answers every open connection with a TCP RST (ECONNRESET, no message from PostgreSQL)
 * For each it reports whether the victim stayed alive and how long until each pool and the WAL
 * stream worked again. A victim that dies is reported with its exit code and the end of its stderr,
 * and a fresh one is forked for the next scenario. The container is removed at the end.
 * Needs Docker. Touches nothing but its own container.
 */
import { execFileSync } from 'child_process';
import { fork, type ChildProcess } from 'child_process';
import { createConnection, createServer, type Socket } from 'net';
import { join } from 'path';
import { Client } from 'pg';

const NAME = process.env.DRILL_CONTAINER ?? 'bf-pgerr-drill';
const PORT = Number(process.env.DRILL_PORT ?? 55491);
const SUPER_PW = 'drill_super';
/** The victim connects here; the relay forwards to PORT. */
const RELAY_PORT = PORT + 1;
const relayPairs = new Set<{ down: Socket; up: Socket }>();
const relay = createServer((down) => {
  const up = createConnection({ host: '127.0.0.1', port: PORT });
  const pair = { down, up };
  relayPairs.add(pair);
  const drop = () => {
    relayPairs.delete(pair);
    down.destroy();
    up.destroy();
  };
  down.on('error', drop).on('close', drop);
  up.on('error', drop).on('close', drop);
  down.pipe(up);
  up.pipe(down);
});
/** Every open connection gets a TCP RST towards the victim. Returns how many. */
function resetAll(): number {
  const n = relayPairs.size;
  for (const p of [...relayPairs]) {
    relayPairs.delete(p);
    p.up.destroy();
    p.down.resetAndDestroy();
  }
  return n;
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function superClient(database = 'postgres'): Client {
  return new Client({ host: 'localhost', port: PORT, user: 'postgres', password: SUPER_PW, database, ssl: { rejectUnauthorized: false } });
}

async function serverUp(ms = 60_000): Promise<void> {
  const end = Date.now() + ms;
  for (;;) {
    const c = superClient();
    c.on('error', () => undefined);
    try {
      await c.connect();
      await c.query('SELECT 1');
      await c.end();
      return;
    } catch {
      await c.end().catch(() => undefined);
      if (Date.now() > end) throw new Error('server did not come up');
      await wait(250);
    }
  }
}

async function setup(): Promise<void> {
  try {
    docker('rm', '-f', NAME);
  } catch {
    /* none */
  }
  docker(
    'run', '-d', '--name', NAME, '-e', `POSTGRES_PASSWORD=${SUPER_PW}`, '-p', `${PORT}:5432`, 'postgres:16',
    '-c', 'ssl=on', '-c', 'ssl_cert_file=/etc/ssl/certs/ssl-cert-snakeoil.pem', '-c', 'ssl_key_file=/etc/ssl/private/ssl-cert-snakeoil.key',
    '-c', 'wal_level=logical', '-c', 'max_slot_wal_keep_size=64MB',
  );
  await wait(1500);
  await serverUp();
  const c = superClient();
  await c.connect();
  for (const x of ['a', 'b']) {
    await c.query(`CREATE ROLE kb_user_${x} LOGIN PASSWORD 'pw_${x}'`);
    await c.query(`CREATE DATABASE kb_proj_${x} OWNER kb_user_${x}`);
    const p = superClient(`kb_proj_${x}`);
    await p.connect();
    await p.query(`CREATE TABLE public.items (id serial PRIMARY KEY, note text); ALTER TABLE public.items OWNER TO kb_user_${x}`);
    if (x === 'a') await p.query(`CREATE PUBLICATION bf_realtime FOR TABLE public.items; CREATE PUBLICATION bf_realtime_ins`);
    await p.end();
  }
  await c.end();
}

interface Victim {
  child: ChildProcess;
  exit: Promise<{ code: number | null; signal: string | null }>;
  stderr: string[];
  request(cmd: string, extra?: Record<string, unknown>): Promise<any>;
}

function startVictim(): Promise<Victim> {
  const child = fork(join(__dirname, 'victim.ts'), [], {
    execArgv: ['-r', 'ts-node/register/transpile-only'],
    env: { ...process.env, POSTGRES_HOST: 'localhost', POSTGRES_TLS_MODE: 'require', DRILL_PORT: String(RELAY_PORT), DRILL_SUPER_PW: SUPER_PW, TS_NODE_TRANSPILE_ONLY: '1', NO_COLOR: '1' },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  const stderr: string[] = [];
  child.stdout!.on('data', (d) => process.stdout.write(String(d).replace(/^/gm, '    victim| ')));
  child.stderr!.on('data', (d) => {
    stderr.push(String(d));
    process.stdout.write(String(d).replace(/^/gm, '    victim! '));
  });
  const exit = new Promise<{ code: number | null; signal: string | null }>((r) => child.on('exit', (code, signal) => r({ code, signal })));
  const request = (cmd: string, extra: Record<string, unknown> = {}) =>
    new Promise((resolve, reject) => {
      const onMsg = (m: any) => {
        if (m.cmd !== cmd) return;
        child.off('message', onMsg);
        m.ok ? resolve(m.result) : reject(new Error(m.error));
      };
      child.on('message', onMsg);
      exit.then((e) => reject(Object.assign(new Error('victim exited'), { exit: e })));
      child.send({ cmd, ...extra });
    });
  return new Promise((resolve, reject) => {
    child.once('message', (m: any) => (m.ready ? resolve({ child, exit, stderr, request }) : reject(new Error('bad hello'))));
    exit.then((e) => reject(new Error(`victim died at start: ${JSON.stringify(e)}`)));
  });
}

const SCENARIOS: { name: string; run: () => Promise<void> }[] = [
  {
    name: 'a) pg_terminate_backend on all backends',
    run: async () => {
      const c = superClient();
      await c.connect();
      const r = await c.query(
        `SELECT count(*) FILTER (WHERE pg_terminate_backend(pid))::int AS n FROM pg_stat_activity
          WHERE pid <> pg_backend_pid() AND backend_type IN ('client backend', 'walsender')`,
      );
      await c.end();
      console.log(`  terminated ${r.rows[0].n} backends`);
    },
  },
  {
    name: 'b) docker restart',
    run: async () => {
      docker('restart', NAME);
    },
  },
  {
    name: 'c) docker kill + docker start',
    run: async () => {
      docker('kill', NAME);
      await wait(2000);
      docker('start', NAME);
    },
  },
  {
    name: 'd) network reset (TCP RST on every connection)',
    run: async () => {
      console.log(`  reset ${resetAll()} connections`);
    },
  },
];

async function main(): Promise<void> {
  console.log(`drill: container ${NAME} on port ${PORT}`);
  await setup();
  await new Promise<void>((r) => relay.listen(RELAY_PORT, '127.0.0.1', () => r()));
  const summary: string[] = [];
  let victim: Victim | null = null;
  try {
    for (const s of SCENARIOS) {
      console.log(`\n=== ${s.name}`);
      if (!victim) victim = await startVictim();
      const prep = await victim.request('prepare');
      console.log('  prepared:', JSON.stringify(prep));
      const t0 = Date.now();
      await s.run();
      // Did the process die from the disruption? Give it a moment to show.
      const died = await Promise.race([victim.exit, wait(1500).then(() => null)]);
      if (died) {
        const tail = victim.stderr.join('').split('\n').filter(Boolean).slice(-8).join('\n      ');
        console.log(`  VICTIM EXITED code=${died.code} signal=${died.signal} ${((Date.now() - t0) / 1000).toFixed(1)} s after the disruption\n      ${tail}`);
        summary.push(`${s.name}: EXIT code=${died.code} (guard ${prep.guard ? 'on' : 'off'})`);
        victim = null;
        await serverUp();
        continue;
      }
      await serverUp(120_000);
      const up = ((Date.now() - t0) / 1000).toFixed(1);
      let rec: any;
      try {
        rec = await victim.request('recover', { t0 });
      } catch (e: any) {
        console.log(`  VICTIM EXITED during recovery: ${JSON.stringify(e.exit ?? e.message)}`);
        summary.push(`${s.name}: EXIT during recovery`);
        victim = null;
        continue;
      }
      console.log(`  server accepted connections again after ${up} s`);
      console.log('  recovery:', JSON.stringify(rec, null, 2).replace(/\n/g, '\n  '));
      const per = Object.values(rec['next query OK after'] as Record<string, string>);
      summary.push(
        `${s.name}: ALIVE (guard ${prep.guard ? 'on' : 'off'}); server back ${up} s; pools OK ${per.join(', ')}; WAL ${rec['WAL stream delivers again after']}; in-flight ${rec['query in flight']}`,
      );
    }
  } finally {
    if (victim) await victim.request('stop').catch(() => undefined);
    relay.close();
    resetAll();
    try {
      docker('rm', '-f', NAME);
    } catch {
      /* gone */
    }
  }
  console.log('\n=== summary\n' + summary.join('\n'));
}

main().catch((e) => {
  console.error(e);
  try {
    docker('rm', '-f', NAME);
  } catch {
    /* gone */
  }
  process.exit(1);
});
