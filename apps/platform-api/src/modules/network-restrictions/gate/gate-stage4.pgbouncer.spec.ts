/**
 * Stage 4: the public pooled port behind the gate, against a real PgBouncer 1.25 (auth_type=plain,
 * client_tls_sslmode=require, as on the cluster) in front of PostgreSQL 16, with node-postgres. Each behaviour is run
 * through the gate and, where it compares, against PgBouncer directly. Runs only with:
 *
 *   PG_GATE_TEST_POOLER_URL=postgresql://kb_user_a:pwa@127.0.0.1:56432/kb_a        a project role on the pooler
 *   PG_GATE_TEST_POOLER_ADMIN_URL=postgresql://pgb_admin:adminpw@127.0.0.1:56432/pgbouncer
 *   PG_GATE_TEST_POOLER_SOCKET=/sock/.s.PGSQL.6432   optional: the pooler's unix socket (the gate's stage 4 upstream);
 *                                                     unset, the gate uses loopback TLS to the URL's host and port
 *   PG_GATE_TEST_IDLE_MS=70000                        optional: how long the idle-connection test waits (default 5000)
 *
 * The SIGTERM test starts `node dist/pg-gate` (run `npm run build` first; skipped without dist).
 */
import { spawn } from 'child_process';
import { existsSync, mkdtempSync, writeFileSync } from 'fs';
import { connect as netConnect, Server } from 'net';
import { tmpdir } from 'os';
import { join } from 'path';
import { Client } from 'pg';
import { generateProjectCa, issueServerCertificate } from '../../db-certificates/db-cert-openssl';
import { startGate } from './gate-server';

const url = process.env.PG_GATE_TEST_POOLER_URL;
const adminUrl = process.env.PG_GATE_TEST_POOLER_ADMIN_URL;
const socket = process.env.PG_GATE_TEST_POOLER_SOCKET || undefined;
const idleMs = Number(process.env.PG_GATE_TEST_IDLE_MS || 5_000);
const d = url && adminUrl ? describe : describe.skip;
jest.setTimeout(Math.max(120_000, idleMs + 60_000));

d(`stage 4: pooled listener in front of PgBouncer 1.25 (${socket ? 'unix socket' : 'loopback TLS'})`, () => {
  const target = new URL(url ?? 'postgresql://u:p@127.0.0.1:1/x');
  const user = decodeURIComponent(target.username);
  const password = decodeURIComponent(target.password);
  const database = target.pathname.slice(1);
  let gate: Server;
  let port: number;
  let certDir: string;
  const admin = new Client({ connectionString: adminUrl, ssl: { rejectUnauthorized: false } });
  const lines: string[] = [];

  beforeAll(async () => {
    const ca = await generateProjectCa('db.example.test', 'shared');
    const leaf = await issueServerCertificate('db.example.test', ca);
    certDir = mkdtempSync(join(tmpdir(), 'gate-s4-pgb-'));
    writeFileSync(join(certDir, 'server.crt'), leaf.certPem);
    writeFileSync(join(certDir, 'server.key'), leaf.keyPem);
    gate = startGate({
      listenPort: 0,
      listenHost: '127.0.0.1',
      upstreamHost: target.hostname,
      upstreamPort: Number(target.port),
      upstreamSocket: socket,
      cert: Buffer.from(leaf.certPem),
      key: Buffer.from(leaf.keyPem),
      rules: () => ({ version: 1, generatedAt: '', tlsRequiredEverywhere: true, databases: {} }),
      requireProxyHeader: false,
      log: (l) => lines.push(l),
    });
    await new Promise<void>((r) => gate.on('listening', () => r()));
    port = (gate.address() as any).port;
    await admin.connect();
  });

  afterAll(async () => {
    await admin.query('RESUME').catch(() => undefined);
    await admin.end().catch(() => undefined);
    await new Promise<void>((r) => gate?.close(() => r()));
  });

  const via = (where: 'gate' | 'pooler', over: Partial<{ statement_timeout: number }> = {}) => {
    const c = new Client({
      host: where === 'gate' ? '127.0.0.1' : target.hostname,
      port: where === 'gate' ? port : Number(target.port),
      user,
      password,
      database,
      ssl: { rejectUnauthorized: false },
      connectionTimeoutMillis: 10_000,
      ...over,
    });
    c.on('error', () => undefined);
    return c;
  };
  const usedClients = async () => Number((await admin.query('SHOW LISTS')).rows.find((r: any) => r.list === 'used_clients')?.items);

  it('plaintext is refused by the gate even though the unix socket would not ask for TLS', async () => {
    const c = new Client({ host: '127.0.0.1', port, user, password, database, ssl: false });
    c.on('error', () => undefined);
    await expect(c.connect()).rejects.toThrow(/requires an encrypted connection/);
  });

  it('a CancelRequest through the gate cancels the statement, as through PgBouncer', async () => {
    for (const where of ['pooler', 'gate'] as const) {
      const c = via(where);
      await c.connect();
      const running = c.query('SELECT pg_sleep(20)');
      await new Promise((r) => setTimeout(r, 300));
      const key = Buffer.alloc(16);
      key.writeUInt32BE(16, 0);
      key.writeUInt32BE(80877102, 4);
      key.writeInt32BE((c as any).processID, 8);
      key.writeInt32BE((c as any).secretKey, 12);
      const s = netConnect({ host: where === 'gate' ? '127.0.0.1' : target.hostname, port: where === 'gate' ? port : Number(target.port) }, () => s.write(key));
      s.on('error', () => undefined);
      await expect(running).rejects.toThrow(/canceling statement due to user request/);
      expect((await c.query('SELECT 1 AS one')).rows[0].one).toBe(1);
      await c.end();
    }
  });

  it('large rows both ways (16 MiB out, 8 MiB in) arrive whole', async () => {
    const c = via('gate');
    await c.connect();
    const out = await c.query("SELECT repeat('x', 16 * 1024 * 1024) AS big");
    expect(out.rows[0].big.length).toBe(16 * 1024 * 1024);
    const payload = 'y'.repeat(8 * 1024 * 1024);
    const back = await c.query('SELECT length($1::text) AS n, md5($1::text) AS h', [payload]);
    expect(Number(back.rows[0].n)).toBe(payload.length);
    const direct = via('pooler');
    await direct.connect();
    expect((await direct.query('SELECT md5($1::text) AS h', [payload])).rows[0].h).toBe(back.rows[0].h);
    await direct.end();
    await c.end();
  });

  it('many short connections leave nothing behind', async () => {
    const before = await usedClients();
    const t0 = Date.now();
    for (let i = 0; i < 100; i++) {
      const c = via('gate');
      await c.connect();
      await c.query('SELECT 1');
      await c.end();
    }
    const perConnection = (Date.now() - t0) / 100;
    await new Promise((r) => setTimeout(r, 500));
    expect(await usedClients()).toBe(before);
    // Recorded, not asserted (machines differ): shown with --verbose.
    console.log(`100 sequential connect+query+close through the gate: ${perConnection.toFixed(1)} ms each`);
  });

  it('PgBouncer PAUSE holds queries through the gate until RESUME; RELOAD changes nothing for open sessions', async () => {
    const c = via('gate');
    await c.connect();
    await c.query('SELECT 1');
    await admin.query('PAUSE');
    let answered = false;
    const q = c.query('SELECT 2 AS two').then((r) => {
      answered = true;
      return r;
    });
    await new Promise((r) => setTimeout(r, 1_000));
    expect(answered).toBe(false);
    await admin.query('RESUME');
    expect((await q).rows[0].two).toBe(2);
    await admin.query('RELOAD');
    expect((await c.query('SELECT 3 AS three')).rows[0].three).toBe(3);
    await c.end();
  });

  it(`an idle session (${Math.round(idleMs / 1000)} s) is still usable`, async () => {
    const c = via('gate');
    await c.connect();
    await c.query('SELECT 1');
    await new Promise((r) => setTimeout(r, idleMs));
    expect((await c.query('SELECT 4 AS four')).rows[0].four).toBe(4);
    await c.end();
  });

  const dist = join(__dirname, '../../../../dist/pg-gate.js');
  (existsSync(dist) ? it : it.skip)('SIGTERM: open sessions keep working, new ones are refused, the process ends with the last session', async () => {
    const rulesFile = join(certDir, 'gate-rules.json');
    writeFileSync(rulesFile, JSON.stringify({ version: 1, generatedAt: '', tlsRequiredEverywhere: true, databases: {} }));
    const listen = 30000 + Math.floor(Math.random() * 20000);
    const child = spawn(process.execPath, [dist], {
      env: {
        ...process.env,
        PG_GATE_LISTEN_PORT: String(listen),
        PG_GATE_UPSTREAM: `${target.hostname}:${target.port}`,
        ...(socket ? { PG_GATE_UPSTREAM_SOCKET: socket } : {}),
        PG_GATE_CERT: join(certDir, 'server.crt'),
        PG_GATE_KEY: join(certDir, 'server.key'),
        PG_GATE_RULES_FILE: rulesFile,
        PG_GATE_STATUS_FILE: join(certDir, 'gate-status.json'),
        PG_GATE_REQUIRE_PROXY: 'false',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (b) => (out += b));
    const exited = new Promise<number | null>((r) => child.on('exit', (code) => r(code)));
    for (let i = 0; i < 100 && !out.includes('listening on'); i++) await new Promise((r) => setTimeout(r, 50));
    const mk = () => {
      const c = new Client({ host: '127.0.0.1', port: listen, user, password, database, ssl: { rejectUnauthorized: false }, connectionTimeoutMillis: 3_000 });
      c.on('error', () => undefined);
      return c;
    };
    const open = mk();
    await open.connect();
    const busy = open.query('SELECT pg_sleep(2), 5 AS five');
    child.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 300));
    await expect(mk().connect()).rejects.toThrow();
    expect((await busy).rows[0].five).toBe(5);
    expect((await open.query('SELECT 6 AS six')).rows[0].six).toBe(6);
    let ended = false;
    void exited.then(() => (ended = true));
    await new Promise((r) => setTimeout(r, 500));
    expect(ended).toBe(false);
    await open.end();
    expect(await exited).toBe(0);
  });
});
