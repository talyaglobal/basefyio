/**
 * POSTGRES_TLS_MODE against real PostgreSQL servers. Skipped unless both are given:
 *
 *   PG_TLS_TEST_URL    superuser URL of a server with ssl=on and `hostnossl all all all reject`
 *                      (and `hostssl replication ...`), wal_level=logical
 *   PG_PLAIN_TEST_URL  superuser URL of a server with ssl=off (the switch-unset case)
 *   PG_TLS_TEST_CA     the CA that signed the TLS server's certificate (verify-full check)
 *   PG_TLS_TEST_DOCKER optional: the TLS server's container, to run psql at the server's version
 *
 * The helper reads process.env, so each block sets POSTGRES_HOST / POSTGRES_TLS_MODE itself.
 */
import { execFile } from 'child_process';
import { promisify } from 'util';
import { Client, Pool } from 'pg';
import { ReplicationConnection } from '../../modules/realtime-data/wal/replication-connection';
import { dropWalSlot, withAdmin } from '../../modules/realtime-data/wal/wal-admin';
import { WAL_SLOT_PREFIX } from '../../modules/realtime-data/wal/wal.constants';
import { platformPgChildEnv, platformPgConnectionString, platformPgSsl, resetPlatformPgTlsCache } from './pg-ssl';

const TLS_URL = process.env.PG_TLS_TEST_URL;
const PLAIN_URL = process.env.PG_PLAIN_TEST_URL;
const CA = process.env.PG_TLS_TEST_CA;
const DOCKER = process.env.PG_TLS_TEST_DOCKER;
const d = TLS_URL && PLAIN_URL ? describe : describe.skip;
const run = promisify(execFile);

interface Login {
  host: string;
  port: number;
  user: string;
  password: string;
}
const loginOf = (url: string): Login => {
  const u = new URL(url);
  return { host: u.hostname, port: Number(u.port || 5432), user: decodeURIComponent(u.username), password: decodeURIComponent(u.password) };
};

const saved = { ...process.env };
function setEnv(over: Record<string, string | undefined>) {
  for (const k of ['POSTGRES_HOST', 'POSTGRES_TLS_MODE', 'POSTGRES_TLS_CA_FILE', 'POSTGRES_TLS_HOSTS', 'PGSSLMODE']) delete process.env[k];
  for (const [k, v] of Object.entries(over)) if (v !== undefined) process.env[k] = v;
  resetPlatformPgTlsCache();
}

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
async function connectLatency(make: () => Client, n: number): Promise<number> {
  const times: number[] = [];
  for (let i = 0; i < n; i++) {
    const t0 = process.hrtime.bigint();
    const c = make();
    await c.connect();
    await c.query('select 1');
    await c.end();
    times.push(Number(process.hrtime.bigint() - t0) / 1e6);
  }
  return median(times);
}

d('platform pg TLS on real servers', () => {
  jest.setTimeout(60_000);
  const stamp = Date.now().toString(36);
  const role = `kb_user_tls_${stamp}`;
  const rolePw = `pw_${stamp}`;
  const db = `kb_tls_${stamp}`;
  const tls = TLS_URL ? loginOf(TLS_URL) : (null as unknown as Login);
  const plain = PLAIN_URL ? loginOf(PLAIN_URL) : (null as unknown as Login);
  const latency: Record<string, number> = {};

  beforeAll(async () => {
    setEnv({ POSTGRES_HOST: tls.host, POSTGRES_TLS_MODE: 'require' });
    await withAdmin(tls, 'postgres', async (c) => {
      await c.query(`CREATE ROLE ${role} LOGIN PASSWORD '${rolePw}'`);
      await c.query(`CREATE DATABASE ${db} OWNER ${role}`);
    });
    await withAdmin(tls, db, async (c) => {
      await c.query(`SET ROLE ${role}`);
      await c.query('CREATE TABLE public.t (id int primary key, v text)');
      await c.query('RESET ROLE');
      await c.query('CREATE PUBLICATION tls_pub FOR TABLE public.t');
    });
  });

  afterAll(async () => {
    setEnv({ POSTGRES_HOST: tls.host, POSTGRES_TLS_MODE: 'require' });
    await withAdmin(tls, 'postgres', async (c) => {
      await c.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1`, [db]);
      await c.query(`DROP DATABASE IF EXISTS ${db}`);
      await c.query(`DROP ROLE IF EXISTS ${role}`);
    }).catch(() => undefined);
    process.env = saved;
    resetPlatformPgTlsCache();
    // eslint-disable-next-line no-console
    console.log('connect+select1+end median ms', latency);
  });

  it('the server really refuses plaintext (pg_hba hostnossl reject)', async () => {
    const c = new Client({ ...tls, database: 'postgres' });
    await expect(c.connect()).rejects.toThrow(/no encryption/);
  });

  it('switch on: a project-role pool is encrypted and reuses one TLS session', async () => {
    setEnv({ POSTGRES_HOST: tls.host, POSTGRES_TLS_MODE: 'require' });
    const pool = new Pool({ host: tls.host, ssl: platformPgSsl(tls.host), port: tls.port, user: role, password: rolePw, database: db, max: 1 });
    try {
      const pids = new Set<number>();
      for (let i = 0; i < 5; i++) {
        const r = await pool.query('SELECT pg_backend_pid() AS pid, (SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()) AS ssl');
        expect(r.rows[0].ssl).toBe(true);
        pids.add(r.rows[0].pid);
      }
      expect(pids.size).toBe(1);
      expect(pool.totalCount).toBe(1);
    } finally {
      await pool.end();
    }
  });

  it('switch on: statement_timeout, a cancel request and a client-side timeout all work over TLS', async () => {
    setEnv({ POSTGRES_HOST: tls.host, POSTGRES_TLS_MODE: 'require' });
    const cfg = { host: tls.host, ssl: platformPgSsl(tls.host), port: tls.port, user: role, password: rolePw, database: db };
    const pool = new Pool({ ...cfg, max: 1, statement_timeout: 200 });
    try {
      await expect(pool.query('SELECT pg_sleep(5)')).rejects.toMatchObject({ code: '57014' });
      expect((await pool.query('SELECT 1 AS one')).rows[0].one).toBe(1); // pool still usable
    } finally {
      await pool.end();
    }
    // The protocol cancel request (its own TLS connection, same options).
    const busy = new Client(cfg);
    await busy.connect();
    try {
      const q = busy.query('SELECT pg_sleep(10)');
      await new Promise((r) => setTimeout(r, 200));
      const started = Date.now();
      (new Client(cfg) as any).cancel(busy, (busy as any).activeQuery);
      await expect(q).rejects.toMatchObject({ code: '57014' });
      expect(Date.now() - started).toBeLessThan(5_000);
    } finally {
      await busy.end();
    }
    const timed = new Client({ ...cfg, query_timeout: 200 } as any);
    await timed.connect();
    await expect(timed.query('SELECT pg_sleep(5)')).rejects.toThrow(/timeout/i);
    await timed.end().catch(() => undefined);
  });

  it('switch on: the WAL client (replication, no ssl in its target) and slot admin run over TLS', async () => {
    setEnv({ POSTGRES_HOST: tls.host, POSTGRES_TLS_MODE: 'require' });
    const slot = `${WAL_SLOT_PREFIX}tls_${stamp}`;
    // Targets as wal-lifecycle / wal-slot-guard build them today: no ssl key at all.
    const rep = new ReplicationConnection({ ...tls, database: db }, `bf-wal-tls-${stamp}`);
    const errors: Error[] = [];
    rep.on('error', (e: Error) => errors.push(e)); // WalStream listens the same way
    await rep.connect();
    try {
      await rep.identifySystem();
      const { consistentPoint } = await rep.createSlot(slot, false);
      rep.start({ slot, startLsn: consistentPoint, publications: ['tls_pub'], streaming: false });
      await new Promise((r) => setTimeout(r, 500));
      const r = await withAdmin(tls, 'postgres', (c) =>
        c.query(
          `SELECT s.ssl FROM pg_stat_replication r JOIN pg_stat_ssl s USING (pid) WHERE r.application_name = $1`,
          [`bf-wal-tls-${stamp}`],
        ),
      );
      expect(r.rows).toEqual([{ ssl: true }]);
      // dropWalSlot terminates the active walsender, then drops: both over TLS admin sessions.
      expect(await dropWalSlot(tls, slot, db)).toBe(true);
      await new Promise((r) => setTimeout(r, 200));
      expect(errors.map((e) => e.message)).toEqual(['Connection terminated unexpectedly']);
    } finally {
      await rep.close();
    }
  });

  it('switch on: verify-full accepts the right CA and refuses a wrong one', async () => {
    if (!CA) return;
    setEnv({ POSTGRES_HOST: tls.host, POSTGRES_TLS_MODE: 'verify-full', POSTGRES_TLS_CA_FILE: CA });
    const ok = new Client({ ...tls, ssl: platformPgSsl(tls.host), database: 'postgres' });
    await ok.connect();
    await ok.end();
    latency.verifyFull = await connectLatency(() => new Client({ ...tls, ssl: platformPgSsl(tls.host), database: 'postgres' }), 30);
    const wrong = CA.replace(/ca\.crt$/, 'other-ca.crt');
    setEnv({ POSTGRES_HOST: tls.host, POSTGRES_TLS_MODE: 'verify-full', POSTGRES_TLS_CA_FILE: wrong });
    const bad = new Client({ ...tls, ssl: platformPgSsl(tls.host), database: 'postgres' });
    await expect(bad.connect()).rejects.toThrow(/self[- ]signed|unable to verify|certificate/i);
  });

  it('switch on: a connection string loses its own sslmode=disable for our host', async () => {
    setEnv({ POSTGRES_HOST: tls.host, POSTGRES_TLS_MODE: 'require' });
    const url = `postgresql://${role}:${rolePw}@${tls.host}:${tls.port}/${db}?sslmode=disable`;
    const c = new Client({ ...platformPgConnectionString(url) });
    await c.connect();
    const r = await c.query('SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()');
    expect(r.rows[0].ssl).toBe(true);
    await c.end();
  });

  it('switch on: psql gets TLS only through its own environment', async () => {
    if (!DOCKER) return;
    setEnv({ POSTGRES_HOST: 'localhost', POSTGRES_TLS_MODE: 'require' });
    const psql = (extra: Record<string, string>) =>
      run('docker', [
        'exec',
        ...Object.entries({ PGPASSWORD: rolePw, ...extra }).flatMap(([k, v]) => ['-e', `${k}=${v}`]),
        DOCKER,
        'psql', '-h', 'localhost', '-U', role, '-d', db, '-Atc', 'SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()',
      ]);
    expect((await psql(platformPgChildEnv('localhost'))).stdout.trim()).toBe('t');
    // libpq's default is sslmode=prefer: TLS when offered, plaintext otherwise. A child that is
    // told to skip TLS is refused here, which the helper's PGSSLMODE=require rules out.
    expect((await psql({})).stdout.trim()).toBe('t');
    await expect(psql({ PGSSLMODE: 'disable' })).rejects.toThrow(/no encryption/);
  });

  it('switch unset: plaintext server, no ssl option, nothing changes', async () => {
    setEnv({ POSTGRES_HOST: plain.host });
    expect(platformPgSsl(plain.host)).toBeUndefined();
    expect(platformPgChildEnv(plain.host)).toEqual({});
    const pool = new Pool({ host: plain.host, ssl: platformPgSsl(plain.host), port: plain.port, user: plain.user, password: plain.password, database: 'postgres', max: 1 });
    try {
      const r = await pool.query('SELECT (SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()) AS ssl, current_setting($1) AS s', ['ssl']);
      expect(r.rows[0]).toEqual({ ssl: false, s: 'off' });
    } finally {
      await pool.end();
    }
    // Same server, an ssl=off server and switch on would fail loudly (no silent plaintext):
    setEnv({ POSTGRES_HOST: plain.host, POSTGRES_TLS_MODE: 'require' });
    const c = new Client({ ...plain, ssl: platformPgSsl(plain.host), database: 'postgres' });
    await expect(c.connect()).rejects.toThrow(/does not support SSL/);
  });

  it('measures connect latency, plaintext vs TLS', async () => {
    setEnv({ POSTGRES_HOST: plain.host });
    await connectLatency(() => new Client({ ...plain, database: 'postgres' }), 5); // warm-up
    latency.plain = await connectLatency(() => new Client({ ...plain, ssl: platformPgSsl(plain.host), database: 'postgres' }), 30);
    setEnv({ POSTGRES_HOST: tls.host, POSTGRES_TLS_MODE: 'require' });
    await connectLatency(() => new Client({ ...tls, ssl: platformPgSsl(tls.host), database: 'postgres' }), 5);
    latency.require = await connectLatency(() => new Client({ ...tls, ssl: platformPgSsl(tls.host), database: 'postgres' }), 30);
    expect(latency.require).toBeGreaterThan(0);
  });
});
