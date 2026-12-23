/**
 * The database gate's direct listener against a real PostgreSQL 16, with real clients (node-postgres in process,
 * psql when it is on the PATH). Runs only with PG_GATE_TEST_URL set to a superuser URL of a throwaway server:
 *
 *   docker run -d --rm --name pg-gate-test -e POSTGRES_PASSWORD=pw -p 127.0.0.1:55871:5432 postgres:16
 *   PG_GATE_TEST_URL=postgresql://postgres:pw@127.0.0.1:55871/postgres npx jest gate-direct.pg
 *
 * The second part (one CA per project under concurrent issuance) also needs DB_TLS_PG_TEST_URL: a database with
 * the migrations applied (`DATABASE_URL=… npx prisma migrate deploy`) and DB_CRED_ENC_KEY in the environment.
 *
 * The test creates two project databases and roles with a random tag and drops exactly those afterwards.
 */
import { execFile, execFileSync } from 'child_process';
import { randomBytes } from 'crypto';
import { mkdtempSync, writeFileSync } from 'fs';
import { createServer as createTcpServer, connect as netConnect, Server, Socket } from 'net';
import { connect as tlsConnect } from 'tls';
import { tmpdir } from 'os';
import { join } from 'path';
import { Client, ClientConfig } from 'pg';
import { generateProjectCa, issueServerCertificate } from '../../db-certificates/db-cert-openssl';
import { CancelKeyRegistry, DirectLimits } from './gate-direct';
import { DIRECT_MESSAGES, DirectOptions, rebuildStartup, startGate } from './gate-server';
import { errorFields, scramExchange, ScramRun, ScramVariant, serverFirst, tlsTo } from '../../../../test/gate-scram-client';
import { GateTlsState } from './gate-tls';

const url = process.env.PG_GATE_TEST_URL;
const d = url ? describe : describe.skip;
jest.setTimeout(60_000);

const SUFFIX = 'db.example.test';
const tag = randomBytes(3).toString('hex');
const P1 = `aaaaaaaa-${tag.slice(0, 4)}-4000-8000-000000000001`;
const P2 = `bbbbbbbb-${tag.slice(0, 4)}-4000-8000-000000000002`;
const H1 = `${P1}.${SUFFIX}`;
const H2 = `${P2}.${SUFFIX}`;
const DB1 = `kb_t1_${tag}`;
const DB2 = `kb_t2_${tag}`;
const U1 = `kb_user_t1_${tag}`;
const U1RO = `kb_user_t1_${tag}_readonly`;
const U2 = `kb_user_t2_${tag}`;
const PW = `pw-${randomBytes(8).toString('hex')}`;

function run(cmd: string, args: string[], env: Record<string, string> = {}, timeoutMs = 20_000): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { env: { ...process.env, ...env }, timeout: timeoutMs }, (err: any, stdout, stderr) =>
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, out: `${stdout}${stderr}` }),
    );
  });
}

let havePsql = false;
try {
  execFileSync('psql', ['--version'], { stdio: 'ignore' });
  havePsql = true;
} catch {
  havePsql = false;
}

d('direct listener against PostgreSQL 16', () => {
  const admin = new Client({ connectionString: url ?? 'postgresql://unused@127.0.0.1:1/x' });
  const upstream = new URL(url ?? 'postgresql://unused@127.0.0.1:1/x');
  let gate: Server;
  let port: number;
  let ca1: string;
  let ca2: string;
  let caFile1: string;
  let caFile2: string;
  const limits = new DirectLimits(2, 3);
  const cancelKeys = new CancelKeyRegistry();
  const open: Client[] = [];
  let tls: GateTlsState;
  let shared: { certPem: string; keyPem: string };

  /** Another gate on the same certificates, with its own caps (default ones unless given). */
  async function extraGate(direct: Partial<DirectOptions> = {}): Promise<{ server: Server; port: number; limits: DirectLimits }> {
    const l = direct.limits ?? new DirectLimits({});
    const server = startGate({
      mode: 'direct',
      listenPort: 0,
      listenHost: '127.0.0.1',
      upstreamHost: upstream.hostname,
      upstreamPort: Number(upstream.port || 5432),
      cert: Buffer.from(shared.certPem),
      key: Buffer.from(shared.keyPem),
      rules: () => ({ version: 1, generatedAt: '', tlsRequiredEverywhere: true, databases: {} }),
      tls: () => tls,
      requireProxyHeader: false,
      direct: { cancelKeys: new CancelKeyRegistry(), allowNew: () => ({ ok: true }), ...direct, limits: l },
    });
    await new Promise<void>((r) => server.on('listening', () => r()));
    return { server, port: (server.address() as any).port, limits: l };
  }

  beforeAll(async () => {
    await admin.connect();
    for (const [u, pw] of [[U1, PW], [U1RO, PW], [U2, PW]]) await admin.query(`CREATE ROLE "${u}" LOGIN PASSWORD '${pw}'`);
    await admin.query(`CREATE DATABASE "${DB1}" OWNER "${U1}"`);
    await admin.query(`CREATE DATABASE "${DB2}" OWNER "${U2}"`);
    await admin.query(`GRANT CONNECT ON DATABASE "${DB1}" TO "${U1RO}"`);

    const c1 = await generateProjectCa(H1, P1);
    const c2 = await generateProjectCa(H2, P2);
    ca1 = c1.certPem;
    ca2 = c2.certPem;
    const dir = mkdtempSync(join(tmpdir(), 'gate-pg-'));
    caFile1 = join(dir, 'ca1.crt');
    caFile2 = join(dir, 'ca2.crt');
    writeFileSync(caFile1, ca1);
    writeFileSync(caFile2, ca2);
    const l1 = await issueServerCertificate(H1, c1);
    const l2 = await issueServerCertificate(H2, c2);
    // The shared certificate the gate serves without SNI: any other self-signed one.
    const sharedCa = await generateProjectCa('db.example.test', 'shared');
    shared = await issueServerCertificate('db.example.test', sharedCa);
    tls = new GateTlsState({
      version: 1,
      hosts: {
        [H1]: { projectId: P1, database: DB1, roles: [U1, U1RO], cert: l1.certPem, key: l1.keyPem },
        [H2]: { projectId: P2, database: DB2, roles: [U2], cert: l2.certPem, key: l2.keyPem },
      },
    });
    gate = startGate({
      mode: 'direct',
      listenPort: 0,
      listenHost: '127.0.0.1',
      upstreamHost: upstream.hostname,
      upstreamPort: Number(upstream.port || 5432),
      cert: Buffer.from(shared.certPem),
      key: Buffer.from(shared.keyPem),
      rules: () => ({ version: 1, generatedAt: '', tlsRequiredEverywhere: true, databases: {} }),
      tls: () => tls,
      requireProxyHeader: false,
      direct: { limits, cancelKeys, allowNew: () => ({ ok: true }), authTimeoutMs: 1_500 },
    });
    await new Promise<void>((r) => gate.on('listening', () => r()));
    port = (gate.address() as any).port;
  });

  afterAll(async () => {
    for (const c of open) await c.end().catch(() => undefined);
    await new Promise<void>((r) => gate?.close(() => r()));
    for (const db of [DB1, DB2]) await admin.query(`DROP DATABASE IF EXISTS "${db}" WITH (FORCE)`).catch(() => undefined);
    for (const u of [U1, U1RO, U2]) await admin.query(`DROP ROLE IF EXISTS "${u}"`).catch(() => undefined);
    await admin.end();
  });

  /** node-postgres with verify-full semantics: the CA, the host name for SNI and the check, 127.0.0.1 to dial. */
  function pgClient(over: Partial<ClientConfig> & { servername?: string; ca?: string | false } = {}): Client {
    const { servername = H1, ca = ca1, ...rest } = over;
    const c = new Client({
      host: '127.0.0.1',
      port,
      user: U1,
      password: PW,
      database: DB1,
      ssl: ca === false ? false : { ca, servername, rejectUnauthorized: true },
      connectionTimeoutMillis: 5_000,
      ...rest,
    });
    c.on('error', () => undefined);
    return c;
  }
  async function connected(over: Parameters<typeof pgClient>[0] = {}): Promise<Client> {
    const c = pgClient(over);
    await c.connect();
    open.push(c);
    return c;
  }
  /** Ends a client and, for one on the main gate, waits until the gate has freed its slot: a slot is only
   *  given back once PostgreSQL has closed the backend, a moment after the client's end() resolves. */
  async function close(c: Client) {
    const before = limits.active;
    await c.end();
    open.splice(open.indexOf(c), 1);
    for (let i = 0; i < 100 && before > 0 && limits.active >= before; i++) await new Promise((r) => setTimeout(r, 10));
  }

  describe('node-postgres', () => {
    it('connects with verify-full and the project CA, and reaches the project database', async () => {
      const c = await connected();
      const r = await c.query('SELECT current_database() AS db, current_user AS u, ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()');
      // The gate-to-PostgreSQL hop is plain TCP on the node; the client's TLS ends at the gate.
      expect(r.rows[0]).toEqual({ db: DB1, u: U1, ssl: false });
      await close(c);
    });

    it("fails with another project's CA and with a wrong host name", async () => {
      await expect(pgClient({ ca: ca2 }).connect()).rejects.toThrow(/certificate|self.signed|unable to verify/i);
      await expect(pgClient({ servername: 'other.db.example.test' }).connect()).rejects.toThrow(/certificate|altnames|self.signed|unable to verify/i);
      // The other project's own host with its own CA verifies, but this project's role and database are refused.
      await expect(pgClient({ servername: H2, ca: ca2 }).connect()).rejects.toThrow(`password authentication failed for user "${U1}"`);
    });

    it('refuses sslmode=disable', async () => {
      await expect(pgClient({ ca: false }).connect()).rejects.toThrow(DIRECT_MESSAGES.plaintext);
    });

    it("refuses another project's database, the postgres user and a nonexistent role exactly like a wrong password", async () => {
      const failure = async (over: Partial<ClientConfig>) => {
        const err: any = await pgClient(over).connect().then(
          () => null,
          (e) => e,
        );
        return { code: err?.code, message: err?.message, severity: err?.severity };
      };
      const wrongPassword = await failure({ password: 'wrong' });
      expect(wrongPassword).toEqual({ code: '28P01', message: `password authentication failed for user "${U1}"`, severity: 'FATAL' });
      for (const over of [
        { database: DB2 },
        { user: U2, database: DB2 },
        { user: 'postgres', database: 'postgres' },
        { user: 'postgres', database: DB1 },
        { user: 'nobody', database: DB1 },
        { user: 'streaming_replica', database: DB1 },
      ]) {
        const user = over.user ?? U1;
        // The right password for a valid role, or any password for an invalid pair: the same answer as a wrong one.
        expect(await failure(over)).toEqual({ ...wrongPassword, message: `password authentication failed for user "${user}"` });
        expect(await failure({ ...over, password: 'wrong' })).toEqual({ ...wrongPassword, message: `password authentication failed for user "${user}"` });
      }
    });

    it('closes a session that does not finish signing in by the deadline', async () => {
      const t0 = Date.now();
      const closed = await new Promise<number>((resolve, reject) => {
        const raw = netConnect({ host: '127.0.0.1', port }, () => raw.write(Buffer.from([0, 0, 0, 8, 4, 210, 22, 47])));
        raw.once('data', () => {
          const t = tlsConnect({ socket: raw, servername: H1, ca: ca1 }, () => {
            t.write(rebuildStartup({ kind: 'startup', length: 0, database: DB1, user: U1, params: { user: U1, database: DB1 } }));
          });
          t.on('data', () => undefined); // the SASL challenge, never answered
          t.on('error', () => undefined);
        });
        raw.on('error', () => undefined);
        raw.on('close', () => resolve(Date.now() - t0));
        setTimeout(() => reject(new Error('still open')), 10_000);
      });
      expect(closed).toBeGreaterThanOrEqual(1_400);
      expect(closed).toBeLessThan(5_000);
      await new Promise((r) => setTimeout(r, 100));
      expect(limits.pending).toBe(0);
      expect(limits.active).toBe(0);
    });

    it('lets PostgreSQL check the password (wrong password fails as usual)', async () => {
      await expect(pgClient({ password: 'wrong' }).connect()).rejects.toThrow(/password authentication failed/);
    });

    it('LISTEN/NOTIFY works across direct sessions', async () => {
      const a = await connected();
      const b = await connected({ user: U1RO });
      const got = new Promise<string>((resolve) => a.on('notification', (n) => resolve(String(n.payload))));
      await a.query('LISTEN gate_test');
      await b.query("SELECT pg_notify('gate_test', 'hello')");
      await expect(got).resolves.toBe('hello');
      await close(a);
      await close(b);
    });

    it('session advisory locks hold for the session', async () => {
      const a = await connected();
      const b = await connected({ user: U1RO });
      expect((await a.query('SELECT pg_try_advisory_lock(4242) AS ok')).rows[0].ok).toBe(true);
      expect((await b.query('SELECT pg_try_advisory_lock(4242) AS ok')).rows[0].ok).toBe(false);
      await a.query('SELECT pg_advisory_unlock(4242)');
      expect((await b.query('SELECT pg_try_advisory_lock(4242) AS ok')).rows[0].ok).toBe(true);
      await close(a);
      await close(b);
    });

    it('session prepared statements live for the session (SQL PREPARE and protocol-level named statements)', async () => {
      const a = await connected();
      await a.query('PREPARE add_one(int) AS SELECT $1 + 1 AS n');
      expect((await a.query('EXECUTE add_one(41)')).rows[0].n).toBe(42);
      expect((await a.query('EXECUTE add_one(1)')).rows[0].n).toBe(2);
      for (const v of [1, 2, 3]) expect((await a.query({ name: 'named_q', text: 'SELECT $1::int * 2 AS n', values: [v] })).rows[0].n).toBe(v * 2);
      await a.query('CREATE TEMP TABLE t (x int)');
      await a.query('INSERT INTO t VALUES (1)');
      expect((await a.query('SELECT count(*)::int AS n FROM t')).rows[0].n).toBe(1);
      await close(a);
    });

    it('the per-project cap holds, the total cap holds, and closing releases', async () => {
      const a = await connected();
      const b = await connected();
      await expect(pgClient().connect()).rejects.toThrow(DIRECT_MESSAGES.projectFull);
      const other = await connected({ user: U2, database: DB2, servername: H2, ca: ca2 });
      await expect(pgClient({ user: U2, database: DB2, servername: H2, ca: ca2 }).connect()).rejects.toThrow(DIRECT_MESSAGES.totalFull);
      expect(limits.active).toBe(3);
      await close(a);
      other.end();
      open.splice(open.indexOf(other), 1);
      // A client that vanishes without a Terminate message also frees its slot.
      (b as any).connection.stream.destroy();
      open.splice(open.indexOf(b), 1);
      for (let i = 0; i < 100 && limits.active > 0; i++) await new Promise((r) => setTimeout(r, 20));
      expect(limits.active).toBe(0);
      const again = await connected();
      await close(again);
    });

    it('a CancelRequest through the gate cancels the running statement', async () => {
      const a = await connected();
      const running = a.query('SELECT pg_sleep(20)');
      await new Promise((r) => setTimeout(r, 300));
      const key = Buffer.alloc(16);
      key.writeUInt32BE(16, 0);
      key.writeUInt32BE(80877102, 4);
      key.writeInt32BE((a as any).processID, 8);
      key.writeInt32BE((a as any).secretKey, 12);
      const s = netConnect({ host: '127.0.0.1', port }, () => s.write(key));
      await expect(running).rejects.toThrow(/canceling statement due to user request/);
      expect((await a.query('SELECT 1 AS one')).rows[0].one).toBe(1);
      await close(a);
    });
  });

  describe('sign-in of pairs that are not the project\'s (blocker A)', () => {
    const run = async (port: number, user: string, database: string, password: string, variant: ScramVariant = 'ok'): Promise<ScramRun> => {
      const { t } = await tlsTo(port, H1, ca1);
      return scramExchange(t, { user, database, password, variant });
    };
    /** A run with what may differ between two attempts (nonce, salt) taken out. */
    const shape = (r: ScramRun, user: string) =>
      r.messages.map((m) => {
        if (m.type === 'E') return `E ${errorFields(m.body).join('|').split(`"${user}"`).join('"<user>"')}`;
        if (m.type === 'R' && m.body.readUInt32BE(0) === 11) {
          const sf = serverFirst(m);
          return `R11 r:${sf.r.length} s:${Buffer.from(sf.s, 'base64').length} i:${sf.i}`;
        }
        return `${m.type} ${m.body.toString('hex')}`;
      });

    it('an invalid pair and a wrong password give the same messages, mechanism list, salt length, iterations and error fields', async () => {
      const g = await extraGate();
      try {
        const wrong = await run(g.port, U1, DB1, 'wrong');
        // The line number moves between PostgreSQL releases; that both paths send the same one is checked below.
        expect(shape(wrong, U1).map((m) => m.replace(/\|L=\d+\|/, '|L=<line>|'))).toEqual([
          `R ${Buffer.from('\0\0\0\x0aSCRAM-SHA-256\0\0', 'latin1').toString('hex')}`,
          'R11 r:48 s:16 i:4096',
          'E S=FATAL|V=FATAL|C=28P01|M=password authentication failed for user "<user>"|F=auth.c|L=<line>|R=auth_failed',
        ]);
        for (const [user, db] of [['nobody', DB1], [U1, DB2], [U2, DB2], ['postgres', 'postgres'], [U1, 'postgres']]) {
          const r = await run(g.port, user, db, 'anything');
          expect(shape(r, user)).toEqual(shape(wrong, U1));
          expect(r.closed).toBe(true);
        }
        // Protocol options PostgreSQL does not know: NegotiateProtocolVersion first, on both paths alike.
        const pq = { '_pq_.foo': '1', '_pq_.bar': '2' };
        const withPq = async (user: string, password: string) => scramExchange((await tlsTo(g.port, H1, ca1)).t, { user, database: DB1, password, params: pq });
        const realPq = await withPq(U1, 'wrong');
        expect(realPq.messages[0].type).toBe('v');
        expect(shape(await withPq('nobody', 'x'), 'nobody')).toEqual(shape(realPq, U1));
        // Protocol 3.2 (libpq 18, max_protocol_version=latest): PostgreSQL 16 negotiates down to 3.0, the mock alike.
        const v32 = async (user: string, password: string) =>
          scramExchange((await tlsTo(g.port, H1, ca1)).t, { user, database: DB1, password, version: (3 << 16) | 2 });
        const real32 = await v32(U1, 'wrong');
        expect(real32.messages[0].type).toBe('v');
        expect(shape(await v32('nobody', 'x'), 'nobody')).toEqual(shape(real32, U1));
      } finally {
        g.server.close();
      }
    });

    it('malformed SCRAM messages get the same answer on a valid and an invalid pair', async () => {
      const g = await extraGate();
      try {
        for (const variant of ['badmech', 'cb', 'badnonce', 'garbage1', 'garbage2', 'notp', 'terminate'] as ScramVariant[]) {
          const valid = await run(g.port, U1, DB1, PW, variant);
          const invalid = await run(g.port, 'nobody', DB1, PW, variant);
          expect({ variant, shape: shape(invalid, 'nobody'), closed: invalid.closed }).toEqual({ variant, shape: shape(valid, U1), closed: valid.closed });
          expect(valid.messages[valid.messages.length - 1].type).toBe(variant === 'terminate' ? 'R' : 'E');
          expect(valid.closed).toBe(true);
        }
        // The valid pair still signs in afterwards.
        const { t } = await tlsTo(g.port, H1, ca1);
        const ok = await scramExchange(t, { user: U1, database: DB1, password: PW, timeoutMs: 1_000 });
        expect(ok.messages.some((m) => m.type === 'Z')).toBe(true);
      } finally {
        g.server.close();
      }
    });

    it('the salt is stable per host and user across attempts and gates sharing the secret, as PostgreSQL keeps a role\'s', async () => {
      const secret = Buffer.from('a-shared-mock-secret');
      const a = await extraGate({ mockSecret: secret });
      const b = await extraGate({ mockSecret: secret });
      try {
        const salt = async (port: number, user: string) => serverFirst((await run(port, user, DB1, 'x')).messages[1]).s;
        const real = await salt(a.port, U1);
        expect(await salt(a.port, U1)).toBe(real);
        const mock = await salt(a.port, 'nobody');
        expect(await salt(a.port, 'nobody')).toBe(mock);
        expect(await salt(b.port, 'nobody')).toBe(mock);
        expect(await salt(a.port, 'nobody2')).not.toBe(mock);
      } finally {
        a.server.close();
        b.server.close();
      }
    });

    it('timing: the mock answers within the spread of PostgreSQL\'s own answers', async () => {
      const g = await extraGate();
      const median = (xs: number[]) => [...xs].sort((x, y) => x - y)[Math.floor(xs.length / 2)];
      try {
        const real: ScramRun[] = [];
        const mock: ScramRun[] = [];
        // A fresh gate: its first sign-ins pay for cold connections. The gate follows the median of recent ones,
        // so compare once it has seen a few, as any gate in service has.
        for (let i = 0; i < 8; i++) await run(g.port, U1, DB1, 'wrong');
        for (let i = 0; i < 25; i++) {
          real.push(await run(g.port, U1, DB1, 'wrong'));
          mock.push(await run(g.port, 'nobody', DB1, 'wrong'));
        }
        for (const step of [0, 1, 2]) {
          const r = median(real.map((x) => x.messages[step].afterMs));
          const m = median(mock.map((x) => x.messages[step].afterMs));
          // Same order of magnitude; the network between a client and the gate is far noisier than this.
          // Within half a millisecond, or a quarter of PostgreSQL's own time when that is longer (the fork).
          expect({ step, r, m, close: Math.abs(r - m) <= Math.max(0.5, r / 4) }).toEqual({ step, r, m, close: true });
        }
      } finally {
        g.server.close();
      }
    });

    it('invalid sign-ins hold no PostgreSQL backend and no sign-in slot; a valid one gets in meanwhile', async () => {
      const g = await extraGate();
      const backends = async () =>
        // This spec's own databases only: other specs may use the same server at the same time.
        Number((await admin.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE backend_type = 'client backend' AND pid <> pg_backend_pid() AND (datname = $1 OR usename = $2 OR usename LIKE 'nobody%')", [DB1, U1])).rows[0].n);
      const before = await backends();
      const held: Promise<ScramRun>[] = [];
      try {
        for (let i = 0; i < 30; i++) {
          const { t } = await tlsTo(g.port, H1, ca1);
          held.push(scramExchange(t, { user: `nobody${i}`, database: DB1, password: 'x', variant: 'silent-after-first', timeoutMs: 1_500 }));
        }
        await new Promise((r) => setTimeout(r, 200));
        expect(g.limits.mocks).toBe(30);
        expect(g.limits.pending).toBe(0);
        expect(await backends()).toBe(before);
        const c = new Client({ host: '127.0.0.1', port: g.port, user: U1, password: PW, database: DB1, ssl: { ca: ca1, servername: H1, rejectUnauthorized: true } });
        await c.connect();
        expect((await c.query('SELECT 1 AS one')).rows[0].one).toBe(1);
        await c.end();
      } finally {
        await Promise.all(held);
        g.server.close();
      }
    });

    it('a slow but honest client (300 ms round trip) signs in within the default 5 s deadline', async () => {
      const g = await extraGate();
      // A relay that holds every chunk 150 ms in each direction.
      const relay = createTcpServer((c) => {
        const u = netConnect({ host: '127.0.0.1', port: g.port });
        const delay = (from: Socket, to: Socket) => from.on('data', (d) => setTimeout(() => to.writable && to.write(d), 150));
        delay(c, u);
        delay(u, c);
        for (const [a, b] of [[c, u], [u, c]]) {
          a.on('close', () => setTimeout(() => b.destroy(), 200));
          a.on('error', () => undefined);
        }
      });
      await new Promise<void>((r) => relay.listen(0, '127.0.0.1', () => r()));
      try {
        const t0 = Date.now();
        const c = new Client({ host: '127.0.0.1', port: (relay.address() as any).port, user: U1, password: PW, database: DB1, ssl: { ca: ca1, servername: H1, rejectUnauthorized: true } });
        await c.connect();
        const took = Date.now() - t0;
        expect((await c.query('SELECT current_database() AS db')).rows[0].db).toBe(DB1);
        await c.end();
        expect(took).toBeGreaterThan(1_200);
        expect(took).toBeLessThan(5_000);
      } finally {
        relay.close();
        g.server.close();
      }
    });
  });

  describe('backends of clients that went away (blocker C)', () => {
    const backendsOf = async (user: string) =>
      Number((await admin.query('SELECT count(*)::int AS n FROM pg_stat_activity WHERE usename = $1', [user])).rows[0].n);
    const signIn = async (port: number) => {
      const raw = new Socket();
      raw.on('error', () => undefined);
      const c = new Client({ stream: () => raw, host: '127.0.0.1', port, user: U1, password: PW, database: DB1, ssl: { ca: ca1, servername: H1, rejectUnauthorized: true } } as any);
      c.on('error', () => undefined);
      await c.connect();
      return { c, raw };
    };
    const until = async (cond: () => Promise<boolean> | boolean, ms = 5_000) => {
      for (let i = 0; i < ms / 50; i++) {
        if (await cond()) return true;
        await new Promise((r) => setTimeout(r, 50));
      }
      return cond();
    };

    it('select pg_sleep(120), reset, repeat: never more backends than the cap, and none left over', async () => {
      const g = await extraGate({ limits: new DirectLimits({ perProject: 3, total: 12 }) });
      let most = 0;
      try {
        for (let i = 0; i < 10; i++) {
          const { c, raw } = await signIn(g.port);
          c.query('SELECT pg_sleep(120)').catch(() => undefined);
          await new Promise((r) => setTimeout(r, 100));
          raw.resetAndDestroy();
          await new Promise((r) => setTimeout(r, 100));
          most = Math.max(most, await backendsOf(U1));
        }
        expect(most).toBeLessThanOrEqual(3);
        expect(await until(async () => (await backendsOf(U1)) === 0 && g.limits.active === 0)).toBe(true);
      } finally {
        g.server.close();
      }
    });

    it('a tenant that catches query_canceled keeps its slot counted: a later session gets 53300 until the backend is gone', async () => {
      const g = await extraGate({ limits: new DirectLimits({ perProject: 1, total: 12 }) });
      const owner = new Client({ connectionString: url!.replace(/\/[^/]*$/, `/${DB1}`) });
      await owner.connect();
      try {
        await owner.query(`CREATE OR REPLACE FUNCTION gate_spin() RETURNS void LANGUAGE plpgsql AS $$
          BEGIN LOOP BEGIN PERFORM pg_sleep(0.2); EXCEPTION WHEN query_canceled THEN NULL; END; END LOOP; END $$`);
        await owner.query(`GRANT EXECUTE ON FUNCTION gate_spin() TO "${U1}"`);
        const { c, raw } = await signIn(g.port);
        // The tenant also switches off the connection check the gate set at sign-in.
        await c.query('SET client_connection_check_interval = 0');
        c.query('SELECT gate_spin()').catch(() => undefined);
        await new Promise((r) => setTimeout(r, 300));
        raw.resetAndDestroy();
        await new Promise((r) => setTimeout(r, 2_500));
        // Cancelled (and caught) several times by now; the backend lives and its slot is still counted.
        expect(await backendsOf(U1)).toBe(1);
        expect(g.limits.active).toBe(1);
        const later = new Client({ host: '127.0.0.1', port: g.port, user: U1, password: PW, database: DB1, ssl: { ca: ca1, servername: H1, rejectUnauthorized: true } });
        later.on('error', () => undefined);
        await expect(later.connect()).rejects.toMatchObject({ code: '53300', message: DIRECT_MESSAGES.projectFull });
        // Once PostgreSQL closes the backend the slot is free again.
        await admin.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = $1', [U1]);
        expect(await until(() => g.limits.active === 0)).toBe(true);
        const again = await connected({ port: g.port });
        expect((await again.query('SELECT 1 AS one')).rows[0].one).toBe(1);
        await close(again);
      } finally {
        await admin.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = $1', [U1]).catch(() => undefined);
        await owner.query('DROP FUNCTION IF EXISTS gate_spin()').catch(() => undefined);
        await owner.end();
        g.server.close();
      }
    }, 30_000);

    it('a direct session has client_connection_check_interval set, unless the client set its own', async () => {
      const g = await extraGate();
      try {
        const a = await connected({ port: g.port });
        expect((await a.query('SHOW client_connection_check_interval')).rows[0].client_connection_check_interval).toBe('5s');
        await close(a);
        const b = await connected({ port: g.port, options: '-c client_connection_check_interval=0' } as any);
        expect((await b.query('SHOW client_connection_check_interval')).rows[0].client_connection_check_interval).toBe('0');
        await close(b);
      } finally {
        g.server.close();
      }
    });
  });

  (havePsql ? describe : describe.skip)('psql (libpq)', () => {
    const conn = (over: Record<string, string> = {}) => {
      const p: Record<string, string> = {
        host: H1,
        hostaddr: '127.0.0.1',
        port: String(port),
        user: U1,
        dbname: DB1,
        sslmode: 'verify-full',
        sslrootcert: caFile1,
        connect_timeout: '5',
        ...over,
      };
      return Object.entries(p)
        .map(([k, v]) => `${k}=${v}`)
        .join(' ');
    };
    const psql = (c: string, sql = 'SELECT current_database()') => run('psql', [c, '-Atc', sql], { PGPASSWORD: PW });

    it('verify-full with the project CA works; another CA, a wrong host and sslmode=disable fail', async () => {
      expect(await psql(conn())).toEqual({ code: 0, out: `${DB1}\n` });
      expect((await psql(conn({ sslrootcert: caFile2 }))).out).toMatch(/certificate verify failed/);
      expect((await psql(conn({ host: 'other.db.example.test' }))).out).toMatch(/certificate verify failed|does not match host name/);
      expect((await psql(conn({ sslmode: 'disable' }))).out).toContain(DIRECT_MESSAGES.plaintext);
    });

    it("another project's database, postgres, and replication are refused", async () => {
      expect((await psql(conn({ dbname: DB2 }))).out).toContain(`password authentication failed for user "${U1}"`);
      expect((await psql(conn({ user: 'postgres', dbname: 'postgres' }))).out).toContain('password authentication failed for user "postgres"');
      expect((await psql(conn({ replication: 'database' }), 'IDENTIFY_SYSTEM')).out).toContain(DIRECT_MESSAGES.replication);
    });

    it('channel_binding=require fails (two TLS legs), the default works', async () => {
      expect((await psql(conn({ channel_binding: 'require' }))).code).not.toBe(0);
      expect((await psql(conn({ channel_binding: 'prefer' }))).out).toBe(`${DB1}\n`);
    });

    it('Ctrl-C cancels a running statement', async () => {
      const child = execFile('psql', [conn(), '-Atc', 'SELECT pg_sleep(20)'], { env: { ...process.env, PGPASSWORD: PW } });
      let out = '';
      child.stdout?.on('data', (d) => (out += d));
      child.stderr?.on('data', (d) => (out += d));
      await new Promise((r) => setTimeout(r, 1_500));
      child.kill('SIGINT');
      await new Promise((r) => child.on('exit', r));
      expect(out).toMatch(/canceling statement due to user request/);
    });
  });
});

const certUrl = process.env.DB_TLS_PG_TEST_URL;
(certUrl && process.env.DB_CRED_ENC_KEY ? describe : describe.skip)('one CA per project on PostgreSQL', () => {
  it('two services issuing concurrently for one project leave exactly one CA', async () => {
    const { PrismaClient } = await import('@prisma/client');
    const { DbCertificatesService } = await import('../../db-certificates/db-certificates.service');
    const prisma = new PrismaClient({ datasources: { db: { url: certUrl } } });
    const id = `cccccccc-${tag.slice(0, 4)}-4000-8000-00000000000${Math.floor(Math.random() * 10)}`;
    const teamId = `team-${tag}`;
    try {
      await prisma.$executeRawUnsafe(`INSERT INTO teams (id, name, slug) VALUES ($1, $1, $1)`, teamId);
      await prisma.$executeRawUnsafe(
        `INSERT INTO projects (id, name, slug, db_name, db_user, db_password, keycloak_realm, anon_key, service_key, team_id, updated_at, status)
         VALUES ($1, $1, $1, 'kb_x', 'kb_user_x', 'x', 'r', 'a', 's', $2, now(), 'ACTIVE')`,
        id,
        teamId,
      );
      const cfg = { get: (k: string) => ({ 'dbTls.hostSuffix': SUFFIX } as any)[k] } as any;
      const pooler = { regenerateConfig: async () => undefined } as any;
      const services = Array.from({ length: 4 }, () => new DbCertificatesService(prisma as any, cfg, pooler));
      const rows = await Promise.all(services.map((s) => s.ensure(id)));
      const stored = await prisma.projectDbCertificate.findMany({ where: { projectId: id } });
      expect(stored).toHaveLength(1);
      expect(new Set(rows.map((r) => r!.caFingerprint))).toEqual(new Set([stored[0].caFingerprint]));
      // Deleting the project removes its certificate row (cascade).
      await prisma.$executeRawUnsafe(`DELETE FROM projects WHERE id = $1`, id);
      expect(await prisma.projectDbCertificate.count({ where: { projectId: id } })).toBe(0);
    } finally {
      await prisma.$executeRawUnsafe(`DELETE FROM projects WHERE id = $1`, id).catch(() => undefined);
      await prisma.$executeRawUnsafe(`DELETE FROM teams WHERE id = $1`, teamId).catch(() => undefined);
      await prisma.$disconnect();
    }
  });
});
