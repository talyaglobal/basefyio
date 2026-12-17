/**
 * The gate's pooled listener in front of a real PgBouncer (client_tls_sslmode=require, as on the cluster), with real
 * clients. Runs only when PG_GATE_TEST_POOLER_URL names a project role on a throwaway PgBouncer, and
 * PG_GATE_TEST_POOLER_ADMIN_URL its admin console:
 *
 *   PG_GATE_TEST_POOLER_URL=postgresql://kb_user_a:pwa@127.0.0.1:56432/kb_a
 *   PG_GATE_TEST_POOLER_ADMIN_URL=postgresql://pgb_admin:adminpw@127.0.0.1:56432/pgbouncer
 *
 * (edoburu/pgbouncer:v1.25.1-p0 with auth_type=plain in front of a postgres:16 container.)
 */
import { execFile, execFileSync } from 'child_process';
import { mkdtempSync, writeFileSync } from 'fs';
import { connect as netConnect, Server } from 'net';
import { tmpdir } from 'os';
import { join } from 'path';
import { connect as tlsConnect } from 'tls';
import { Client } from 'pg';
import { generateProjectCa, issueServerCertificate } from '../../db-certificates/db-cert-openssl';
import { DIRECT_MESSAGES, rebuildStartup, startGate } from './gate-server';
import { GateTlsState } from './gate-tls';

const url = process.env.PG_GATE_TEST_POOLER_URL;
const adminUrl = process.env.PG_GATE_TEST_POOLER_ADMIN_URL;
const d = url && adminUrl ? describe : describe.skip;
jest.setTimeout(60_000);

const SUFFIX = 'db.example.test';
const P1 = 'aaaaaaaa-0000-4000-8000-0000000000a1';
const H1 = `${P1}.${SUFFIX}`;

let havePsql = false;
try {
  execFileSync('psql', ['--version'], { stdio: 'ignore' });
  havePsql = true;
} catch {
  havePsql = false;
}

d('pooled listener in front of PgBouncer 1.25', () => {
  const target = new URL(url ?? 'postgresql://u:p@127.0.0.1:1/x');
  const user = decodeURIComponent(target.username);
  const password = decodeURIComponent(target.password);
  const database = target.pathname.slice(1);
  let gate: Server;
  let port: number;
  let ca1: string;
  let caFile: string;
  const admin = new Client({ connectionString: adminUrl, ssl: { rejectUnauthorized: false } });

  beforeAll(async () => {
    const c1 = await generateProjectCa(H1, P1);
    ca1 = c1.certPem;
    caFile = join(mkdtempSync(join(tmpdir(), 'gate-pgb-')), 'ca.crt');
    writeFileSync(caFile, ca1);
    const leaf = await issueServerCertificate(H1, c1);
    const sharedCa = await generateProjectCa('db.example.test', 'shared');
    const shared = await issueServerCertificate('db.example.test', sharedCa);
    const tls = new GateTlsState({ version: 1, hosts: { [H1]: { projectId: P1, database, roles: [user], cert: leaf.certPem, key: leaf.keyPem } } });
    gate = startGate({
      listenPort: 0,
      listenHost: '127.0.0.1',
      upstreamHost: target.hostname,
      upstreamPort: Number(target.port),
      cert: Buffer.from(shared.certPem),
      key: Buffer.from(shared.keyPem),
      rules: () => ({ version: 1, generatedAt: '', tlsRequiredEverywhere: true, databases: {} }),
      tls: () => tls,
      requireProxyHeader: false,
    });
    await new Promise<void>((r) => gate.on('listening', () => r()));
    port = (gate.address() as any).port;
    await admin.connect();
  });

  afterAll(async () => {
    await admin.end().catch(() => undefined);
    await new Promise<void>((r) => gate?.close(() => r()));
  });

  /** Every client connection PgBouncer holds, those still signing in included (SHOW CLIENTS leaves those out). */
  const usedClients = async () => Number((await admin.query('SHOW LISTS')).rows.find((r: any) => r.list === 'used_clients')?.items);

  function client(over: { servername?: string; ca?: string; database?: string } = {}) {
    const c = new Client({
      host: '127.0.0.1',
      port,
      user,
      password,
      database: over.database ?? database,
      ssl: over.ca ? { ca: over.ca, servername: over.servername, rejectUnauthorized: true } : { rejectUnauthorized: false },
      connectionTimeoutMillis: 5_000,
    });
    c.on('error', () => undefined);
    return c;
  }

  it('sslmode=require through the gate reaches the project database through PgBouncer', async () => {
    const c = client();
    await c.connect();
    expect((await c.query('SELECT current_user AS u, current_database() AS db')).rows[0]).toEqual({ u: user, db: database });
    await c.end();
  });

  it("the project host verifies with the project's CA (verify-full) and is for its database only", async () => {
    const c = client({ servername: H1, ca: ca1 });
    await c.connect();
    expect((await c.query('SELECT 1 AS one')).rows[0].one).toBe(1);
    await c.end();
    await expect(client({ servername: H1, ca: ca1, database: 'postgres' }).connect()).rejects.toThrow(DIRECT_MESSAGES.mismatch);
  });

  it('a CancelRequest through the gate reaches PgBouncer and cancels the statement', async () => {
    const c = client();
    await c.connect();
    const running = c.query('SELECT pg_sleep(20)');
    await new Promise((r) => setTimeout(r, 300));
    const key = Buffer.alloc(16);
    key.writeUInt32BE(16, 0);
    key.writeUInt32BE(80877102, 4);
    key.writeInt32BE((c as any).processID, 8);
    key.writeInt32BE((c as any).secretKey, 12);
    const s = netConnect({ host: '127.0.0.1', port }, () => s.write(key));
    s.on('error', () => undefined);
    await expect(running).rejects.toThrow(/canceling statement due to user request/);
    await c.end();
  });

  it('a client reset before the pooler is wired leaves no client in PgBouncer', async () => {
    const before = await usedClients();
    for (let i = 0; i < 40; i++) {
      await new Promise<void>((resolve) => {
        const raw = netConnect({ host: '127.0.0.1', port }, () => raw.write(Buffer.from([0, 0, 0, 8, 4, 210, 22, 47])));
        raw.on('error', () => undefined);
        raw.once('data', () => {
          const t = tlsConnect({ socket: raw, rejectUnauthorized: false }, () => {
            t.write(rebuildStartup({ kind: 'startup', length: 0, database, user, params: { user, database } }));
            // Reset after the gate has read the startup and while it connects to the pooler (0 to 4 ms later).
            setTimeout(() => {
              raw.resetAndDestroy();
              resolve();
            }, i % 5);
          });
          t.on('error', () => undefined);
        });
      });
    }
    await new Promise((r) => setTimeout(r, 1_000));
    expect(await usedClients()).toBe(before);
  });

  (havePsql ? it : it.skip)('psql (libpq) with verify-full on the project host', async () => {
    const conn = `host=${H1} hostaddr=127.0.0.1 port=${port} user=${user} dbname=${database} sslmode=verify-full sslrootcert=${caFile} connect_timeout=5`;
    const out = await new Promise<string>((resolve) =>
      execFile('psql', [conn, '-Atc', 'SELECT current_database()'], { env: { ...process.env, PGPASSWORD: password } }, (_e, so, se) => resolve(`${so}${se}`)),
    );
    expect(out).toBe(`${database}\n`);
  });
});
