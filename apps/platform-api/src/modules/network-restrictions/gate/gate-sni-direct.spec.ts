import { execFileSync } from 'child_process';
import { mkdtempSync, readFileSync } from 'fs';
import { createServer as createTcpServer, connect as netConnect, Server, Socket } from 'net';
import { tmpdir } from 'os';
import { join } from 'path';
import { connect as tlsConnect, createSecureContext, TLSSocket } from 'tls';
import { generateProjectCa, issueServerCertificate } from '../../db-certificates/db-cert-openssl';
import { CancelKeyRegistry, DirectLimits, DirectSessions, HandshakeLimiter } from './gate-direct';
import { errorFields, scramExchange, serverFirst } from '../../../../test/gate-scram-client';
import { DIRECT_MESSAGES, directSessionRefusal, rebuildStartup, startGate } from './gate-server';
import { parseStartupPacket } from './pg-startup';
import { GateTlsState } from './gate-tls';

/**
 * The gate over real sockets: SNI picks the project's certificate on both listeners, and the direct listener's
 * checks, caps and cancel routing, against a stand-in PostgreSQL. Real PostgreSQL and real clients are in
 * gate-direct.pg.spec.ts.
 */
let haveOpenssl = true;
try {
  execFileSync('openssl', ['version'], { stdio: 'ignore' });
} catch {
  haveOpenssl = false;
}

const SUFFIX = 'db.example.test';
const P1 = '11111111-1111-4111-8111-111111111111';
const P2 = '22222222-2222-4222-8222-222222222222';
const H1 = `${P1}.${SUFFIX}`;
const H2 = `${P2}.${SUFFIX}`;
const P3 = '33333333-3333-4333-8333-333333333333';
const H3 = `${P3}.${SUFFIX}`;
const SSL_REQUEST = Buffer.from([0, 0, 0, 8, 4, 210, 22, 47]);
const SIG = Buffer.from([0x0d, 0x0a, 0x0d, 0x0a, 0x00, 0x0d, 0x0a, 0x51, 0x55, 0x49, 0x54, 0x0a]);

function proxyV2(ip: number[]): Buffer {
  const body = Buffer.concat([Buffer.from([...ip, 10, 0, 0, 1]), Buffer.from([0xc3, 0x50, 0x14, 0x1d])]);
  const head = Buffer.from([0x21, 0x11, 0, body.length]);
  return Buffer.concat([SIG, head, body]);
}

const startup = (user: string, database: string, extra: Record<string, string> = {}) =>
  rebuildStartup({ kind: 'startup', length: 0, params: { user, database, ...extra }, database, user });

/** PostgreSQL 16's answer to a failed SCRAM sign-in, field by field. */
const pg16AuthFailed = (user: string) => [
  'S=FATAL',
  'V=FATAL',
  'C=28P01',
  `M=password authentication failed for user "${user}"`,
  'F=auth.c',
  'L=331',
  'R=auth_failed',
];

const msg = (type: string, body: Buffer) => {
  const head = Buffer.alloc(5);
  head.write(type, 0, 'ascii');
  head.writeUInt32BE(body.length + 4, 1);
  return Buffer.concat([head, body]);
};

(haveOpenssl ? describe : describe.skip)('gate: SNI and the direct listener', () => {
  let shared: { cert: Buffer; key: Buffer };
  let ca1: string;
  let ca2: string;
  let tlsState: GateTlsState;
  /** H1 and H2 belong to one team, H3 to another. */
  let teamTls: GateTlsState;
  let ca3: string;
  let fakePg: Server;
  let fakePgPort: number;
  const pgSeen: Array<{ kind: 'startup' | 'cancel'; bytes: Buffer; at: number }> = [];
  /** Backends of `linger` sessions whose gate side has ended (FIN seen), kept open until the test closes them. */
  const lingering: Array<{ sock: Socket; fin: boolean }> = [];
  /** Connections the stand-in PostgreSQL holds open (a leak shows up here). */
  const pgOpen = new Set<Socket>();
  let nextPid = 1000;
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const waitFor = async (cond: () => boolean, ms = 2000) => {
    for (let i = 0; i < ms / 10 && !cond(); i++) await sleep(10);
  };

  beforeAll(async () => {
    const dir = mkdtempSync(join(tmpdir(), 'gate-sni-'));
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=db.example.test', '-days', '1', '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem')], { stdio: 'ignore' });
    shared = { cert: readFileSync(join(dir, 'c.pem')), key: readFileSync(join(dir, 'k.pem')) };
    const c1 = await generateProjectCa(H1, P1);
    const c2 = await generateProjectCa(H2, P2);
    ca1 = c1.certPem;
    ca2 = c2.certPem;
    const l1 = await issueServerCertificate(H1, c1);
    const l2 = await issueServerCertificate(H2, c2);
    const c3 = await generateProjectCa(H3, P3);
    ca3 = c3.certPem;
    const l3 = await issueServerCertificate(H3, c3);
    teamTls = new GateTlsState({
      version: 1,
      hosts: {
        [H1]: { projectId: P1, teamId: 'team-a', database: 'kb_one', roles: ['kb_user_one', 'kb_user_one_readonly'], cert: l1.certPem, key: l1.keyPem },
        [H2]: { projectId: P2, teamId: 'team-a', database: 'kb_two', roles: ['kb_user_two'], cert: l2.certPem, key: l2.keyPem },
        [H3]: { projectId: P3, teamId: 'team-b', database: 'kb_three', roles: ['kb_user_three'], cert: l3.certPem, key: l3.keyPem },
      },
    } as any);
    tlsState = new GateTlsState({
      version: 1,
      hosts: {
        [H1]: { projectId: P1, database: 'kb_one', roles: ['kb_user_one', 'kb_user_one_readonly'], cert: l1.certPem, key: l1.keyPem },
        [H2]: { projectId: P2, database: 'kb_two', roles: ['kb_user_two'], cert: l2.certPem, key: l2.keyPem },
      },
    });

    // Stand-in PostgreSQL: plaintext; answers a startup with AuthenticationOk, BackendKeyData and ReadyForQuery,
    // then echoes; records cancel requests. A role it does not know gets PostgreSQL's wrong-password answer.
    // application_name `silent` never gets an answer; `slowready` gets it after 200 ms.
    // Half-open allowed so a backend can be made to outlive the gate's end of the connection (`linger`).
    fakePg = createTcpServer({ allowHalfOpen: true }, (sock) => {
      pgOpen.add(sock);
      sock.on('close', () => pgOpen.delete(sock));
      sock.on('error', () => undefined);
      let linger = false;
      sock.on('end', () => {
        if (linger) lingering.push({ sock, fin: true });
        else sock.end();
      });
      sock.once('data', async (b) => {
        if (b.readUInt32BE(4) === 80877102) {
          pgSeen.push({ kind: 'cancel', bytes: Buffer.from(b), at: Date.now() });
          return sock.end();
        }
        pgSeen.push({ kind: 'startup', bytes: Buffer.from(b), at: Date.now() });
        const parsed = parseStartupPacket(b);
        const params = parsed.ok && parsed.packet.kind === 'startup' ? parsed.packet.params : {};
        if (!['kb_user_one', 'kb_user_one_readonly', 'kb_user_two', 'kb_user_three'].includes(params.user)) {
          return sock.end(msg('E', Buffer.from(`SFATAL\0VFATAL\0C28P01\0Mpassword authentication failed for user "${params.user}"\0\0`)));
        }
        if (params.application_name === 'silent') return;
        // A backend busy in a statement that ignores the client leaving (it catches query_canceled).
        if (params.application_name === 'linger') linger = true;
        if (params.application_name === 'slowready') await sleep(200);
        if (sock.destroyed) return;
        const key = Buffer.alloc(8);
        key.writeUInt32BE(nextPid++, 0);
        key.writeUInt32BE(0xabcdef01, 4);
        sock.write(Buffer.concat([msg('R', Buffer.alloc(4)), msg('K', key), msg('Z', Buffer.from('I'))]));
        sock.on('data', (d) => sock.write(d));
      });
    });
    await new Promise<void>((r) => fakePg.listen(0, '127.0.0.1', () => r()));
    fakePgPort = (fakePg.address() as any).port;
  });
  afterAll(() => fakePg.close());

  const OPEN_RULES = { version: 1 as const, generatedAt: '', tlsRequiredEverywhere: true, databases: {} as any };

  function gate(opts: {
    mode?: 'pooled' | 'direct';
    rules?: any;
    limits?: DirectLimits;
    allowNew?: () => any;
    requireProxy?: boolean;
    trusted?: string[];
    cancelKeys?: CancelKeyRegistry;
    sessions?: DirectSessions;
    authTimeoutMs?: number;
    tls?: GateTlsState;
    mockSecret?: Buffer;
  }) {
    const server = startGate({
      mode: opts.mode,
      listenPort: 0,
      listenHost: '127.0.0.1',
      upstreamHost: '127.0.0.1',
      upstreamPort: fakePgPort,
      cert: shared.cert,
      key: shared.key,
      rules: () => (opts.rules === undefined ? OPEN_RULES : opts.rules),
      tls: () => opts.tls ?? tlsState,
      requireProxyHeader: opts.requireProxy ?? false,
      proxyTrustedCidrs: opts.trusted ?? ['127.0.0.1/32'],
      direct:
        opts.mode === 'direct'
          ? {
              limits: opts.limits ?? new DirectLimits(5, 40),
              cancelKeys: opts.cancelKeys ?? new CancelKeyRegistry(),
              sessions: opts.sessions,
              allowNew: opts.allowNew ?? (() => ({ ok: true })),
              authTimeoutMs: opts.authTimeoutMs,
              mockSecret: opts.mockSecret,
            }
          : undefined,
    });
    return new Promise<{ server: Server; port: number }>((r) => server.on('listening', () => r({ server, port: (server.address() as any).port })));
  }

  /** TLS like libpq: SSLRequest, 'S', handshake with SNI. Resolves with the socket and the certificate's CN. */
  function tlsClient(port: number, opts: { servername?: string; ca?: string; prefix?: Buffer }) {
    return new Promise<{ t: TLSSocket; raw: Socket; cn: string }>((resolve, reject) => {
      const raw = netConnect({ host: '127.0.0.1', port }, () => raw.write(Buffer.concat([opts.prefix ?? Buffer.alloc(0), SSL_REQUEST])));
      raw.once('data', (b) => {
        if (b.toString() !== 'S') return reject(new Error(`answer ${b.toString()}`));
        const t = tlsConnect(
          { socket: raw, servername: opts.servername, ca: opts.ca, rejectUnauthorized: !!opts.ca, ...(opts.ca ? {} : { checkServerIdentity: () => undefined }) },
          () => resolve({ t, raw, cn: (t.getPeerCertificate() as any)?.subject?.CN ?? '' }),
        );
        t.once('error', reject);
      });
      raw.once('error', reject);
      raw.once('close', () => reject(new Error('closed by the gate')));
    });
  }

  const firstBytes = (s: TLSSocket | Socket) =>
    new Promise<Buffer>((resolve) => {
      const chunks: Buffer[] = [];
      s.on('data', (d) => {
        chunks.push(d);
        if (Buffer.concat(chunks).includes(Buffer.from('Z'))) resolve(Buffer.concat(chunks));
      });
      s.once('end', () => resolve(Buffer.concat(chunks)));
      s.once('close', () => resolve(Buffer.concat(chunks)));
    });
  const errorText = (b: Buffer) => (b[0] === 0x45 ? b.toString('utf8') : '');

  it('pooled: a project host gets its own certificate, verified with its own CA; no SNI gets the shared one', async () => {
    const { server, port } = await gate({});
    try {
      const a = await tlsClient(port, { servername: H1, ca: ca1 });
      expect(a.cn).toBe(H1);
      a.t.destroy();
      await expect(tlsClient(port, { servername: H1, ca: ca2 })).rejects.toThrow();
      const shared1 = await tlsClient(port, {});
      expect(shared1.cn).toBe('db.example.test');
      shared1.t.destroy();
      const other = await tlsClient(port, { servername: 'db.example.test' });
      expect(other.cn).toBe('db.example.test');
      other.t.destroy();
    } finally {
      server.close();
    }
  });

  it("pooled: a project host is for that project's database only", async () => {
    const { server, port } = await gate({});
    try {
      const c = await tlsClient(port, { servername: H1, ca: ca1 });
      c.t.write(startup('kb_user_two', 'kb_two'));
      expect(errorText(await firstBytes(c.t))).toContain(DIRECT_MESSAGES.mismatch);
    } finally {
      server.close();
    }
  });

  it('direct: a project role reaches PostgreSQL over plain TCP with the startup replayed', async () => {
    const { server, port } = await gate({ mode: 'direct' });
    try {
      pgSeen.length = 0;
      const c = await tlsClient(port, { servername: H1, ca: ca1 });
      c.t.write(startup('kb_user_one', 'kb_one', { application_name: 'spec' }));
      const b = await firstBytes(c.t);
      expect(b[0]).toBe(0x52); // AuthenticationOk from the stand-in
      expect(pgSeen[0].kind).toBe('startup');
      expect(pgSeen[0].bytes.toString('utf8')).toContain('application_name\0spec');
      c.t.destroy();
    } finally {
      server.close();
    }
  });

  it('direct: refuses plaintext, a missing or unknown host, another database and a platform role', async () => {
    const { server, port } = await gate({ mode: 'direct' });
    try {
      const plain = netConnect({ host: '127.0.0.1', port }, () => plain.write(startup('kb_user_one', 'kb_one')));
      expect(errorText(await firstBytes(plain))).toContain(DIRECT_MESSAGES.plaintext);

      const noSni = await tlsClient(port, {});
      noSni.t.write(startup('kb_user_one', 'kb_one'));
      expect(errorText(await firstBytes(noSni.t))).toContain(DIRECT_MESSAGES.unknownHost);

      // Not this project's pair, or a platform one: the gate runs PostgreSQL's mock SCRAM exchange itself and
      // answers exactly what a wrong password for that name gives; PostgreSQL never sees the attempt.
      for (const [user, db] of [['kb_user_one', 'kb_two'], ['kb_user_two', 'kb_two'], ['postgres', 'postgres'], ['postgres', 'kb_one'], ['streaming_replica', 'kb_one']]) {
        pgSeen.length = 0;
        const c = await tlsClient(port, { servername: H1, ca: ca1 });
        const run = await scramExchange(c.t, { user, database: db, password: 'anything' });
        expect(run.messages.map((m) => m.type)).toEqual(['R', 'R', 'E']);
        expect(run.messages[0].body).toEqual(Buffer.from('\0\0\0\x0aSCRAM-SHA-256\0\0', 'latin1'));
        expect(errorFields(run.messages[2].body)).toEqual(pg16AuthFailed(user));
        expect(pgSeen).toEqual([]);
      }
      const repl = await tlsClient(port, { servername: H1, ca: ca1 });
      repl.t.write(startup('kb_user_one', 'kb_one', { replication: 'database' }));
      expect(errorText(await firstBytes(repl.t))).toContain(DIRECT_MESSAGES.replication);
    } finally {
      server.close();
    }
  });

  it("direct: applies the project's network rules", async () => {
    const rules = { version: 1, generatedAt: '', tlsRequiredEverywhere: true, databases: { kb_one: { allowedCidrs: ['203.0.113.0/24'], tlsRequired: true } } };
    const { server, port } = await gate({ mode: 'direct', rules });
    try {
      const refused = await tlsClient(port, { servername: H1, ca: ca1, prefix: proxyV2([198, 51, 100, 1]) });
      refused.t.write(startup('kb_user_one', 'kb_one'));
      expect(errorText(await firstBytes(refused.t))).toContain('198.51.100.1');
      const allowed = await tlsClient(port, { servername: H1, ca: ca1, prefix: proxyV2([203, 0, 113, 5]) });
      allowed.t.write(startup('kb_user_one', 'kb_one'));
      expect((await firstBytes(allowed.t))[0]).toBe(0x52);
      allowed.t.destroy();
      // No PROXY header and so no address: a restricted database is refused.
      const unknown = await tlsClient(port, { servername: H1, ca: ca1 });
      unknown.t.write(startup('kb_user_one', 'kb_one'));
      expect(errorText(await firstBytes(unknown.t))).toContain('unknown address');
    } finally {
      server.close();
    }
  });

  it('a PROXY header from a peer outside the trusted ranges is refused', async () => {
    const { server, port } = await gate({ mode: 'direct', trusted: ['10.99.0.0/16'] });
    try {
      await expect(tlsClient(port, { servername: H1, ca: ca1, prefix: proxyV2([203, 0, 113, 5]) })).rejects.toThrow();
    } finally {
      server.close();
    }
  });

  it('direct: refuses new sessions while PostgreSQL is not on this node', async () => {
    const { server, port } = await gate({ mode: 'direct', allowNew: () => ({ ok: false, reason: 'other node' }) });
    try {
      const c = await tlsClient(port, { servername: H1, ca: ca1 });
      c.t.write(startup('kb_user_one', 'kb_one'));
      const e = errorText(await firstBytes(c.t));
      expect(e).toContain('C57P03');
      expect(e).toContain(DIRECT_MESSAGES.paused);
    } finally {
      server.close();
    }
  });

  it('direct: the per-project cap holds and every close path releases the slot', async () => {
    const limits = new DirectLimits(2, 3);
    const { server, port } = await gate({ mode: 'direct', limits });
    const open = async (host: string, ca: string, user: string, db: string) => {
      const c = await tlsClient(port, { servername: host, ca });
      c.t.write(startup(user, db));
      return { c, first: await firstBytes(c.t) };
    };
    try {
      const a = await open(H1, ca1, 'kb_user_one', 'kb_one');
      const b = await open(H1, ca1, 'kb_user_one_readonly', 'kb_one');
      const full = await open(H1, ca1, 'kb_user_one', 'kb_one');
      expect(errorText(full.first)).toContain('C53300');
      expect(errorText(full.first)).toContain(DIRECT_MESSAGES.projectFull);
      const other = await open(H2, ca2, 'kb_user_two', 'kb_two');
      expect(other.first[0]).toBe(0x52);
      const total = await open(H2, ca2, 'kb_user_two', 'kb_two');
      expect(errorText(total.first)).toContain(DIRECT_MESSAGES.totalFull);
      expect(limits.active).toBe(3);
      // Client closes cleanly, client is reset, and the server side ends: each frees its slot.
      a.c.t.end();
      b.c.raw.destroy();
      other.c.t.destroy();
      for (let i = 0; i < 50 && limits.active > 0; i++) await new Promise((r) => setTimeout(r, 10));
      expect(limits.active).toBe(0);
      const again = await open(H1, ca1, 'kb_user_one', 'kb_one');
      expect(again.first[0]).toBe(0x52);
      again.c.t.destroy();
    } finally {
      server.close();
    }
  });

  it('direct: a client reset before PostgreSQL is wired leaves nothing open (no leaked backend)', async () => {
    const limits = new DirectLimits(5, 40);
    const { server, port } = await gate({ mode: 'direct', limits });
    try {
      await waitFor(() => pgOpen.size === 0);
      const before = pgOpen.size;
      for (let i = 0; i < 40; i++) {
        const c = await tlsClient(port, { servername: H1, ca: ca1 });
        c.t.write(startup('kb_user_one', 'kb_one', { application_name: 'silent' }));
        // Reset at once: the gate reads the startup and the reset together, as in the reviewer's rst.js.
        c.raw.resetAndDestroy();
      }
      await sleep(300);
      expect(pgOpen.size).toBe(before);
      expect(limits.pending).toBe(0);
      expect(limits.active).toBe(0);
    } finally {
      server.close();
    }
  });

  it('direct: a session that does not sign in is closed at the deadline and never takes a project slot', async () => {
    const limits = new DirectLimits(1, 12, 6, 2);
    const { server, port } = await gate({ mode: 'direct', limits, authTimeoutMs: 400 });
    try {
      const silent = await tlsClient(port, { servername: H1, ca: ca1 });
      silent.t.write(startup('kb_user_one', 'kb_one', { application_name: 'silent' }));
      const silentClosed = new Promise((r) => silent.raw.once('close', r));
      await waitFor(() => limits.pending === 1);
      expect(limits.activeFor(P1)).toBe(0);
      // The project's one slot is still free for a client that signs in.
      const ok = await tlsClient(port, { servername: H1, ca: ca1 });
      ok.t.write(startup('kb_user_one', 'kb_one'));
      expect((await firstBytes(ok.t))[0]).toBe(0x52);
      expect(limits.activeFor(P1)).toBe(1);
      const t0 = Date.now();
      await silentClosed;
      expect(Date.now() - t0).toBeLessThan(3_000);
      await waitFor(() => limits.pending === 0);
      expect(limits.pending).toBe(0);
      ok.t.destroy();
    } finally {
      server.close();
    }
  });

  it('direct: caps sessions that are signing in, in total and per trusted client address', async () => {
    const limits = new DirectLimits(5, 12, 3, 2);
    const { server, port } = await gate({ mode: 'direct', limits, authTimeoutMs: 2000 });
    const silent = async (prefix?: Buffer) => {
      const c = await tlsClient(port, { servername: H1, ca: ca1, prefix });
      c.t.write(startup('kb_user_one', 'kb_one', { application_name: 'silent' }));
      return c;
    };
    const held: any[] = [];
    try {
      held.push(await silent(proxyV2([203, 0, 113, 5])), await silent(proxyV2([203, 0, 113, 5])));
      await waitFor(() => limits.pending === 2);
      const third = await silent(proxyV2([203, 0, 113, 5]));
      expect(errorText(await firstBytes(third.t))).toContain(DIRECT_MESSAGES.busy);
      // Another address still gets in, then the total is reached.
      held.push(await silent(proxyV2([198, 51, 100, 7])));
      await waitFor(() => limits.pending === 3);
      const over = await silent(proxyV2([192, 0, 2, 1]));
      expect(errorText(await firstBytes(over.t))).toContain(DIRECT_MESSAGES.busy);
    } finally {
      for (const c of held) c.raw.destroy();
      server.close();
    }
  });

  it('direct: without a trusted address no per-address cap applies (clients share the node address)', async () => {
    const limits = new DirectLimits(5, 12, 4, 1);
    const { server, port } = await gate({ mode: 'direct', limits, authTimeoutMs: 2000 });
    const held: any[] = [];
    try {
      for (let i = 0; i < 3; i++) {
        const c = await tlsClient(port, { servername: H1, ca: ca1 });
        c.t.write(startup('kb_user_one', 'kb_one', { application_name: 'silent' }));
        held.push(c);
      }
      await waitFor(() => limits.pending === 3);
      expect(limits.pending).toBe(3);
    } finally {
      for (const c of held) c.raw.destroy();
      server.close();
    }
  });

  it('direct: when two sessions sign in for the last slot, the second is refused at ReadyForQuery', async () => {
    const limits = new DirectLimits(1, 12);
    const { server, port } = await gate({ mode: 'direct', limits });
    try {
      const a = await tlsClient(port, { servername: H1, ca: ca1 });
      const b = await tlsClient(port, { servername: H1, ca: ca1 });
      a.t.write(startup('kb_user_one', 'kb_one', { application_name: 'slowready' }));
      b.t.write(startup('kb_user_one', 'kb_one', { application_name: 'slowready' }));
      const [fa, fb] = await Promise.all([firstBytes(a.t), firstBytes(b.t)]);
      const texts = [fa, fb].map((x) => x.toString('utf8'));
      expect(texts.filter((t) => t.includes('C53300')).length).toBe(1);
      expect(limits.activeFor(P1)).toBe(1);
      a.t.destroy();
      b.t.destroy();
      await waitFor(() => limits.active === 0 && limits.pending === 0);
      expect(limits.active + limits.pending).toBe(0);
    } finally {
      server.close();
    }
  });

  it('direct: a reload ends sessions whose host is gone or whose address is no longer allowed', async () => {
    const sessions = new DirectSessions();
    const { server, port } = await gate({ mode: 'direct', sessions });
    try {
      const c = await tlsClient(port, { servername: H1, ca: ca1, prefix: proxyV2([198, 51, 100, 1]) });
      c.t.write(startup('kb_user_one', 'kb_one'));
      expect((await firstBytes(c.t))[0]).toBe(0x52);
      const closed = new Promise((r) => c.raw.once('close', r));
      expect(sessions.size).toBe(1);
      const open = { version: 1, generatedAt: '', tlsRequiredEverywhere: true, databases: {} } as any;
      expect(sessions.revalidate((s) => directSessionRefusal(s, tlsState, open))).toBe(0);
      const locked = { ...open, databases: { kb_one: { allowedCidrs: ['203.0.113.0/24'], tlsRequired: true } } };
      expect(sessions.revalidate((s) => directSessionRefusal(s, tlsState, locked))).toBe(1);
      await closed;
      await waitFor(() => sessions.size === 0);
      expect(sessions.size).toBe(0);
    } finally {
      server.close();
    }
  });

  /** A sign-in that stops after the server's first message and holds the connection. */
  async function holdSignIn(port: number, host: string, ca: string, user: string, db: string, extra: Record<string, string> = {}) {
    const c = await tlsClient(port, { servername: host, ca });
    c.t.write(startup(user, db, { application_name: 'silent', ...extra }));
    return c;
  }
  const firstMessage = (t: TLSSocket) =>
    new Promise<Buffer>((resolve) => {
      let b = Buffer.alloc(0);
      const on = (d: Buffer) => {
        b = Buffer.concat([b, d]);
        if (b.length >= 5 && b.length >= 1 + b.readUInt32BE(1)) {
          t.off('data', on);
          resolve(b.subarray(0, 1 + b.readUInt32BE(1)));
        }
      };
      t.on('data', on);
      t.once('close', () => resolve(b));
    });
  const SASL = msg('R', Buffer.from('\0\0\0\x0aSCRAM-SHA-256\0\0', 'latin1'));

  it('direct (A): an invalid pair holds no PostgreSQL connection and no sign-in slot a valid one needs', async () => {
    const limits = new DirectLimits({ perProject: 5, total: 12, pendingPerHost: 2, pendingPerTeam: 4, pending: 12, mock: 64 });
    const { server, port } = await gate({ mode: 'direct', limits, authTimeoutMs: 3000 });
    const held: any[] = [];
    try {
      await waitFor(() => pgOpen.size === 0);
      pgSeen.length = 0;
      for (let i = 0; i < 20; i++) {
        const c = await holdSignIn(port, H1, ca1, `nobody${i}`, 'kb_one');
        expect(await firstMessage(c.t)).toEqual(SASL);
        held.push(c);
      }
      expect(pgSeen).toEqual([]);
      expect(pgOpen.size).toBe(0);
      expect(limits.pending).toBe(0);
      expect(limits.mocks).toBe(20);
      // Twenty credential-less sign-ins on the host: a valid one still gets in.
      const ok = await tlsClient(port, { servername: H1, ca: ca1 });
      ok.t.write(startup('kb_user_one', 'kb_one'));
      expect((await firstBytes(ok.t))[0]).toBe(0x52);
      ok.t.destroy();
    } finally {
      for (const c of held) c.raw.destroy();
      server.close();
    }
  });

  it('direct (A): the mock SCRAM exchange: mechanism list, nonce, a 16-byte salt stable per host and user, 4096 iterations, 28P01', async () => {
    const secret = Buffer.from('mock-secret-one');
    const one = await gate({ mode: 'direct', mockSecret: secret });
    const two = await gate({ mode: 'direct', mockSecret: secret });
    const other = await gate({ mode: 'direct', mockSecret: Buffer.from('another-secret') });
    const salt = async (port: number, host: string, ca: string, user: string) => {
      const c = await tlsClient(port, { servername: host, ca });
      const run = await scramExchange(c.t, { user, database: 'kb_one', password: 'x' });
      expect(run.messages.map((m) => m.type)).toEqual(['R', 'R', 'E']);
      expect(run.messages[0].body.readUInt32BE(0)).toBe(10);
      expect(run.messages[1].body.readUInt32BE(0)).toBe(11);
      const sf = serverFirst(run.messages[1]);
      expect(Buffer.from(sf.s, 'base64')).toHaveLength(16);
      expect(sf.i).toBe('4096');
      // The client's 24-character nonce plus 18 random bytes (24 base64 characters), as PostgreSQL makes it.
      expect(sf.r).toHaveLength(48);
      expect(errorFields(run.messages[2].body)).toEqual(pg16AuthFailed(user));
      expect(run.closed).toBe(true);
      return sf.s;
    };
    try {
      const s1 = await salt(one.port, H1, ca1, 'nobody');
      expect(await salt(one.port, H1, ca1, 'nobody')).toBe(s1);
      expect(await salt(two.port, H1, ca1, 'nobody')).toBe(s1);
      expect(await salt(one.port, H1, ca1, 'somebody')).not.toBe(s1);
      expect(await salt(one.port, H2, ca2, 'nobody')).not.toBe(s1);
      expect(await salt(other.port, H1, ca1, 'nobody')).not.toBe(s1);
    } finally {
      one.server.close();
      two.server.close();
      other.server.close();
    }
  });

  it('direct (A): sign-in caps per project host, per team and in total; other hosts and teams still sign in', async () => {
    const limits = new DirectLimits({ perProject: 5, perTeam: 10, total: 12, pendingPerHost: 2, pendingPerTeam: 3, pending: 12, mock: 64 });
    const { server, port } = await gate({ mode: 'direct', limits, tls: teamTls, authTimeoutMs: 3000 });
    const held: any[] = [];
    try {
      held.push(await holdSignIn(port, H1, ca1, 'kb_user_one', 'kb_one'), await holdSignIn(port, H1, ca1, 'kb_user_one', 'kb_one'));
      await waitFor(() => limits.pending === 2);
      const third = await holdSignIn(port, H1, ca1, 'kb_user_one', 'kb_one');
      expect(errorText(await firstBytes(third.t))).toContain(DIRECT_MESSAGES.busy);
      // The same team's other host has room for one more (team cap 3), then not.
      held.push(await holdSignIn(port, H2, ca2, 'kb_user_two', 'kb_two'));
      await waitFor(() => limits.pending === 3);
      const team = await holdSignIn(port, H2, ca2, 'kb_user_two', 'kb_two');
      expect(errorText(await firstBytes(team.t))).toContain(DIRECT_MESSAGES.busy);
      // Another team is not affected.
      const b = await tlsClient(port, { servername: H3, ca: ca3 });
      b.t.write(startup('kb_user_three', 'kb_three'));
      expect((await firstBytes(b.t))[0]).toBe(0x52);
      b.t.destroy();
    } finally {
      for (const c of held) c.raw.destroy();
      server.close();
    }
  });

  it('direct (A): signed-in caps per team, so one team with several projects cannot take every slot', async () => {
    const limits = new DirectLimits({ perProject: 3, perTeam: 2, total: 12, pendingPerHost: 2, pendingPerTeam: 4, pending: 12, mock: 64 });
    const { server, port } = await gate({ mode: 'direct', limits, tls: teamTls });
    const open = async (host: string, ca: string, user: string, db: string) => {
      const c = await tlsClient(port, { servername: host, ca });
      c.t.write(startup(user, db));
      return { c, first: await firstBytes(c.t) };
    };
    const conns: any[] = [];
    try {
      conns.push(await open(H1, ca1, 'kb_user_one', 'kb_one'), await open(H2, ca2, 'kb_user_two', 'kb_two'));
      expect(conns.map((x) => x.first[0])).toEqual([0x52, 0x52]);
      const over = await open(H2, ca2, 'kb_user_two', 'kb_two');
      expect(errorText(over.first)).toContain('C53300');
      expect(errorText(over.first)).toContain(DIRECT_MESSAGES.teamFull);
      const otherTeam = await open(H3, ca3, 'kb_user_three', 'kb_three');
      expect(otherTeam.first[0]).toBe(0x52);
      conns.push(otherTeam);
    } finally {
      for (const x of conns) x.c.raw.destroy();
      server.close();
    }
  });

  it('direct (A): filling the mock pool changes no answer: invalid pairs then take the slot a valid one would', async () => {
    const limits = new DirectLimits({ perProject: 5, total: 12, pendingPerHost: 2, pending: 12, mock: 2 });
    const { server, port } = await gate({ mode: 'direct', limits, authTimeoutMs: 3000 });
    const held: any[] = [];
    try {
      for (let i = 0; i < 4; i++) {
        const c = await holdSignIn(port, H1, ca1, 'nobody', 'kb_one');
        expect(await firstMessage(c.t)).toEqual(SASL);
        held.push(c);
      }
      expect(limits.mocks).toBe(2);
      expect(limits.pending).toBe(2);
      // Now the host's sign-in cap is reached: a valid and an invalid pair get the same answer.
      const invalid = await holdSignIn(port, H1, ca1, 'nobody', 'kb_one');
      const valid = await holdSignIn(port, H1, ca1, 'kb_user_one', 'kb_one');
      const [a, b] = [await firstBytes(invalid.t), await firstBytes(valid.t)];
      expect(errorText(a)).toContain(DIRECT_MESSAGES.busy);
      expect(a).toEqual(b);
    } finally {
      for (const c of held) c.raw.destroy();
      server.close();
    }
  });

  it('direct (A): a sign-in that never finishes is closed at the default deadline of about 5 s', async () => {
    const limits = new DirectLimits({ perProject: 5, total: 12, pendingPerHost: 2, pending: 12, mock: 8 });
    const server = startGate({
      mode: 'direct',
      listenPort: 0,
      listenHost: '127.0.0.1',
      upstreamHost: '127.0.0.1',
      upstreamPort: fakePgPort,
      cert: shared.cert,
      key: shared.key,
      rules: () => OPEN_RULES,
      tls: () => tlsState,
      requireProxyHeader: false,
      direct: { limits, cancelKeys: new CancelKeyRegistry(), allowNew: () => ({ ok: true }) },
    });
    await new Promise<void>((r) => server.on('listening', () => r()));
    const port = (server.address() as any).port;
    try {
      const t0 = Date.now();
      const c = await holdSignIn(port, H1, ca1, 'nobody', 'kb_one');
      c.t.resume();
      await new Promise((r) => c.raw.once('close', r));
      const took = Date.now() - t0;
      expect(took).toBeGreaterThanOrEqual(4_500);
      expect(took).toBeLessThan(9_000);
      expect(limits.mocks).toBe(0);
    } finally {
      server.close();
    }
  }, 15_000);

  it('direct (C): a client that leaves gets its backend cancelled, and the slot stays counted until PostgreSQL closes it', async () => {
    const limits = new DirectLimits({ perProject: 1, total: 12, pendingPerHost: 2, pending: 12 });
    const { server, port } = await gate({ mode: 'direct', limits });
    try {
      lingering.length = 0;
      const a = await tlsClient(port, { servername: H1, ca: ca1 });
      a.t.write(startup('kb_user_one', 'kb_one', { application_name: 'linger' }));
      const first = await firstBytes(a.t);
      const k = first.indexOf(Buffer.from('K'));
      const key = first.subarray(k + 5, k + 13);
      expect(limits.activeFor(P1)).toBe(1);
      pgSeen.length = 0;
      const t0 = Date.now();
      a.raw.resetAndDestroy();
      // The gate ends its side towards PostgreSQL (FIN) and sends a CancelRequest for that backend at once.
      await waitFor(() => lingering.length === 1 && pgSeen.some((x) => x.kind === 'cancel'));
      expect(lingering[0].fin).toBe(true);
      const cancels = () => pgSeen.filter((x) => x.kind === 'cancel');
      expect(cancels()[0].bytes.subarray(8, 16)).toEqual(key);
      expect(cancels()[0].at - t0).toBeLessThan(2_000);
      // The backend lives on (the tenant catches query_canceled): the slot is still counted, so the cap holds.
      expect(limits.activeFor(P1)).toBe(1);
      const b = await tlsClient(port, { servername: H1, ca: ca1 });
      b.t.write(startup('kb_user_one', 'kb_one'));
      const refused = errorText(await firstBytes(b.t));
      expect(refused).toContain('C53300');
      expect(refused).toContain(DIRECT_MESSAGES.projectFull);
      // The cancel is repeated with a backoff while the backend lives.
      await waitFor(() => cancels().length >= 2, 3_000);
      expect(cancels().length).toBeGreaterThanOrEqual(2);
      expect(cancels()[1].at - cancels()[0].at).toBeGreaterThanOrEqual(800);
      // PostgreSQL closes the backend: only now is the slot free, and a new session gets in.
      lingering[0].sock.end();
      await waitFor(() => limits.activeFor(P1) === 0);
      expect(limits.activeFor(P1)).toBe(0);
      const c = await tlsClient(port, { servername: H1, ca: ca1 });
      c.t.write(startup('kb_user_one', 'kb_one'));
      expect((await firstBytes(c.t))[0]).toBe(0x52);
      c.t.destroy();
      const n = cancels().length;
      await sleep(1_500);
      // No more cancels once the backend is gone.
      expect(cancels().length).toBe(n);
    } finally {
      for (const l of lingering) l.sock.destroy();
      server.close();
    }
  }, 15_000);

  it('direct (C): a reload that ends a session also keeps its slot until PostgreSQL closes the backend', async () => {
    const limits = new DirectLimits({ perProject: 1, total: 12 });
    const sessions = new DirectSessions();
    const { server, port } = await gate({ mode: 'direct', limits, sessions });
    try {
      lingering.length = 0;
      const a = await tlsClient(port, { servername: H1, ca: ca1 });
      a.t.write(startup('kb_user_one', 'kb_one', { application_name: 'linger' }));
      await firstBytes(a.t);
      const closed = new Promise((r) => a.raw.once('close', r));
      expect(sessions.revalidate(() => 'role or database removed')).toBe(1);
      await closed;
      await waitFor(() => lingering.length === 1);
      expect(limits.activeFor(P1)).toBe(1);
      lingering[0].sock.end();
      await waitFor(() => limits.activeFor(P1) === 0);
      expect(limits.activeFor(P1)).toBe(0);
    } finally {
      for (const l of lingering) l.sock.destroy();
      server.close();
    }
  });

  it('direct (C): sets client_connection_check_interval at sign-in unless the client chose one', async () => {
    const { server, port } = await gate({ mode: 'direct' });
    try {
      pgSeen.length = 0;
      const a = await tlsClient(port, { servername: H1, ca: ca1 });
      a.t.write(startup('kb_user_one', 'kb_one'));
      await firstBytes(a.t);
      a.t.destroy();
      const b = await tlsClient(port, { servername: H1, ca: ca1 });
      b.t.write(startup('kb_user_one', 'kb_one', { client_connection_check_interval: '0' }));
      await firstBytes(b.t);
      b.t.destroy();
      const sent = pgSeen.filter((x) => x.kind === 'startup').map((x) => (parseStartupPacket(x.bytes) as any).packet.params.client_connection_check_interval);
      expect(sent).toEqual(['5000', '0']);
    } finally {
      server.close();
    }
  });

  /** A gate on another node: it never answers itself, only passes connections on to `peers`. */
  async function remoteGate(
    peers: () => Array<{ host: string; port: number }>,
    over: { max?: number; firstByteMs?: number; clientFirstByteMs?: number; maxWaiting?: number; log?: (l: string) => void } = {},
  ) {
    const stats = { tunnels: 0, waiting: 0 };
    const server = startGate({
      mode: 'direct',
      listenPort: 0,
      listenHost: '127.0.0.1',
      upstreamHost: '127.0.0.1',
      upstreamPort: 1, // never dialled: this gate is not on PostgreSQL's node
      cert: shared.cert,
      key: shared.key,
      rules: () => OPEN_RULES,
      tls: () => null, // it holds no project certificate: TLS cannot end here
      requireProxyHeader: false,
      direct: { limits: new DirectLimits({}), cancelKeys: new CancelKeyRegistry(), allowNew: () => ({ ok: false, reason: 'other node' }) },
      tunnel: { peers, max: over.max ?? 64, firstByteMs: over.firstByteMs, clientFirstByteMs: over.clientFirstByteMs, maxWaiting: over.maxWaiting, stats },
      log: over.log,
    });
    await new Promise<void>((r) => server.on('listening', () => r()));
    return { server, port: (server.address() as any).port, stats };
  }
  /** Connect and report whether the gate accepted the TCP connection and when it closed it. */
  const probe = (port: number, send?: Buffer) =>
    new Promise<{ accepted: boolean; data: Buffer; closedAfterMs: number }>((resolve) => {
      const t0 = Date.now();
      let accepted = false;
      let data = Buffer.alloc(0);
      const s = netConnect({ host: '127.0.0.1', port }, () => {
        accepted = true;
        if (send) s.write(send);
      });
      s.on('data', (d) => (data = Buffer.concat([data, d])));
      s.on('error', () => undefined);
      s.on('close', () => resolve({ accepted, data, closedAfterMs: Date.now() - t0 }));
      setTimeout(() => s.destroy(), 5_000);
    });

  it('direct (B): a gate off PostgreSQL\'s node passes the still-encrypted connection to a peer that is on it', async () => {
    const limits = new DirectLimits({});
    const local = await gate({ mode: 'direct', limits });
    const remote = await remoteGate(() => [{ host: '127.0.0.1', port: local.port }]);
    try {
      // verify-full against the project CA: only the peer holds the project's certificate, so TLS ends there.
      const c = await tlsClient(remote.port, { servername: H1, ca: ca1 });
      expect(c.cn).toBe(H1);
      c.t.write(startup('kb_user_one', 'kb_one'));
      expect((await firstBytes(c.t))[0]).toBe(0x52);
      expect(limits.activeFor(P1)).toBe(1);
      expect(remote.stats.tunnels).toBe(1);
      c.raw.resetAndDestroy();
      await waitFor(() => remote.stats.tunnels === 0 && limits.active === 0);
      expect(remote.stats.tunnels).toBe(0);
      expect(limits.active).toBe(0);
      // A CancelRequest that lands on the remote gate reaches the peer that knows the key.
      const d2 = await tlsClient(remote.port, { servername: H1, ca: ca1 });
      d2.t.write(startup('kb_user_one', 'kb_one'));
      const first = await firstBytes(d2.t);
      const k = first.indexOf(Buffer.from('K'));
      pgSeen.length = 0;
      const s = netConnect({ host: '127.0.0.1', port: remote.port }, () => s.write(Buffer.concat([Buffer.from([0, 0, 0, 16, 4, 210, 22, 46]), first.subarray(k + 5, k + 13)])));
      s.on('error', () => undefined);
      await waitFor(() => pgSeen.some((x) => x.kind === 'cancel'));
      expect(pgSeen.map((x) => x.kind)).toEqual(['cancel']);
      d2.t.destroy();
    } finally {
      remote.server.close();
      local.server.close();
    }
  });

  it('direct (B): with no peer the connection is accepted and closed at once, never refused, and logged at a limited rate', async () => {
    const lines: string[] = [];
    const remote = await remoteGate(() => [], { log: (l) => lines.push(l) });
    try {
      const results = [];
      for (let i = 0; i < 40; i++) results.push(await probe(remote.port, Buffer.from([0, 0, 0, 8, 4, 210, 22, 47])));
      expect(results.every((r) => r.accepted && r.data.length === 0 && r.closedAfterMs < 1_000)).toBe(true);
      expect(lines.filter((l) => l.includes('no gate on PostgreSQL')).length).toBeLessThanOrEqual(20);
      expect(remote.stats.tunnels).toBe(0);
    } finally {
      remote.server.close();
    }
  });

  it('direct (B): the peer port never forwards again: off PostgreSQL\'s node it closes without TLS', async () => {
    // A "peer" that is itself not local and has no tunnel: the loop ends here.
    const peerPort = startGate({
      mode: 'direct',
      listenPort: 0,
      listenHost: '127.0.0.1',
      upstreamHost: '127.0.0.1',
      upstreamPort: fakePgPort,
      cert: shared.cert,
      key: shared.key,
      rules: () => OPEN_RULES,
      tls: () => tlsState,
      requireProxyHeader: false,
      direct: { limits: new DirectLimits({}), cancelKeys: new CancelKeyRegistry(), allowNew: () => ({ ok: false, reason: 'other node' }), notLocal: 'close' },
    });
    await new Promise<void>((r) => peerPort.on('listening', () => r()));
    const pp = (peerPort.address() as any).port;
    const remote = await remoteGate(() => [{ host: '127.0.0.1', port: pp }]);
    try {
      pgSeen.length = 0;
      const r = await probe(remote.port, Buffer.from([0, 0, 0, 8, 4, 210, 22, 47]));
      expect(r).toMatchObject({ accepted: true, data: Buffer.alloc(0) });
      expect(pgSeen).toEqual([]);
      await waitFor(() => remote.stats.tunnels === 0);
      expect(remote.stats.tunnels).toBe(0);
    } finally {
      remote.server.close();
      peerPort.close();
    }
  });

  it('direct (hardening 1): an idle connection is no tunnel; it waits at most clientFirstByteMs, and waiting ones are capped', async () => {
    const local = await gate({ mode: 'direct' });
    const remote = await remoteGate(() => [{ host: '127.0.0.1', port: local.port }], { max: 2, clientFirstByteMs: 2_000, maxWaiting: 21 });
    const idle: Socket[] = [];
    const closedAt: number[] = [];
    const t0 = Date.now();
    const openIdle = (n: number) => {
      for (let i = 0; i < n; i++) {
        const s = netConnect({ host: '127.0.0.1', port: remote.port });
        s.on('error', () => undefined);
        s.on('close', () => closedAt.push(Date.now() - t0));
        idle.push(s);
      }
    };
    try {
      openIdle(20);
      await waitFor(() => remote.stats.waiting === 20);
      // Twenty idle connections wait for their first byte without being tunnels (the tunnel cap is 2).
      expect([remote.stats.waiting, remote.stats.tunnels, closedAt.length]).toEqual([20, 0, 0]);
      const c = await tlsClient(remote.port, { servername: H1, ca: ca1 });
      c.t.write(startup('kb_user_one', 'kb_one'));
      expect((await firstBytes(c.t))[0]).toBe(0x52);
      expect(remote.stats.tunnels).toBe(1);
      c.t.destroy();
      // The waiting ones are capped too: of two more, one waits and one is closed at once.
      openIdle(2);
      await waitFor(() => closedAt.length === 1);
      expect([remote.stats.waiting, closedAt.length]).toEqual([21, 1]);
      expect(closedAt[0]).toBeLessThan(1_800); // at once, not at the 2 s deadline of the waiting ones
      await waitFor(() => closedAt.length === 22, 6_000);
      expect(closedAt.length).toBe(22);
      expect(Math.max(...closedAt)).toBeLessThan(6_000);
      expect(remote.stats.waiting).toBe(0);
      await waitFor(() => remote.stats.tunnels === 0);
      expect(remote.stats.tunnels).toBe(0);
    } finally {
      for (const s of idle) s.destroy();
      remote.server.close();
      local.server.close();
    }
  });

  it('direct (hardening 3): unfinished handshakes are capped, the oldest makes room and the rest close at a short deadline; the pooled listener is not', async () => {
    const handshakes = new HandshakeLimiter(3, 2_000);
    const server = startGate({
      mode: 'direct',
      listenPort: 0,
      listenHost: '127.0.0.1',
      upstreamHost: '127.0.0.1',
      upstreamPort: fakePgPort,
      cert: shared.cert,
      key: shared.key,
      rules: () => OPEN_RULES,
      tls: () => tlsState,
      requireProxyHeader: false,
      direct: { limits: new DirectLimits({}), cancelKeys: new CancelKeyRegistry(), allowNew: () => ({ ok: true }), handshakes },
    });
    await new Promise<void>((r) => server.on('listening', () => r()));
    const port = (server.address() as any).port;
    const pooled = await gate({});
    try {
      // Three clients finish TLS and never send a startup packet.
      const held = [await tlsClient(port, { servername: H1, ca: ca1 }), await tlsClient(port, { servername: H1, ca: ca1 }), await tlsClient(port, { servername: H1, ca: ca1 })];
      expect(handshakes.open).toBe(3);
      const t0 = Date.now();
      for (const h of held) h.t.resume();
      // A fourth client gets in although all places are taken: the oldest unfinished one makes room.
      const fourth = await tlsClient(port, { servername: H1, ca: ca1 });
      fourth.t.write(startup('kb_user_one', 'kb_one'));
      expect((await firstBytes(fourth.t))[0]).toBe(0x52);
      await waitFor(() => held[0].raw.destroyed);
      expect(Date.now() - t0).toBeLessThan(1_500); // to make room, not at the 2 s deadline
      expect(held.map((h) => h.raw.destroyed)).toEqual([true, false, false]);
      expect(handshakes.open).toBe(2);
      fourth.t.destroy();
      await Promise.all(held.map((h) => new Promise((r) => (h.raw.destroyed ? r(null) : h.raw.once('close', r)))));
      expect(Date.now() - t0).toBeLessThan(6_000);
      await waitFor(() => handshakes.open === 0);
      expect(handshakes.open).toBe(0);
      const ok = await tlsClient(port, { servername: H1, ca: ca1 });
      ok.t.write(startup('kb_user_one', 'kb_one'));
      expect((await firstBytes(ok.t))[0]).toBe(0x52);
      expect(handshakes.open).toBe(0);
      ok.t.destroy();
      // The pooled listener keeps its own 10 s and no cap: five idle TLS clients all get in.
      const idle = [];
      for (let i = 0; i < 5; i++) idle.push(await tlsClient(pooled.port, { servername: H1, ca: ca1 }));
      expect(idle.every((x) => !x.raw.destroyed)).toBe(true);
      for (const x of idle) x.raw.destroy();
    } finally {
      server.close();
      pooled.server.close();
    }
  });

  it('direct (B): tunnels are capped, tried peer by peer, and close on reset, FIN, and a silent peer', async () => {
    const local = await gate({ mode: 'direct' });
    // A peer that accepts and never says anything (wedged), and one that refuses.
    const silentPeer = createTcpServer((s) => s.on('error', () => undefined));
    await new Promise<void>((r) => silentPeer.listen(0, '127.0.0.1', () => r()));
    const dead = await new Promise<number>((r) => {
      const t = createTcpServer();
      t.listen(0, '127.0.0.1', () => {
        const p = (t.address() as any).port;
        t.close(() => r(p));
      });
    });
    let peers = [{ host: '127.0.0.1', port: dead }, { host: '127.0.0.1', port: local.port }];
    const remote = await remoteGate(() => peers, { max: 2, firstByteMs: 400 });
    try {
      // A refused peer is skipped.
      const c = await tlsClient(remote.port, { servername: H1, ca: ca1 });
      c.t.write(startup('kb_user_one', 'kb_one'));
      expect((await firstBytes(c.t))[0]).toBe(0x52);
      // FIN from the client closes the tunnel.
      c.t.end();
      await waitFor(() => remote.stats.tunnels === 0);
      expect(remote.stats.tunnels).toBe(0);
      // Cap: two open tunnels, the third connection is closed at once.
      const held = [await tlsClient(remote.port, { servername: H1, ca: ca1 }), await tlsClient(remote.port, { servername: H1, ca: ca1 })];
      expect(remote.stats.tunnels).toBe(2);
      const third = await probe(remote.port, Buffer.from([0, 0, 0, 8, 4, 210, 22, 47]));
      expect(third).toMatchObject({ accepted: true, data: Buffer.alloc(0) });
      for (const h of held) h.raw.resetAndDestroy();
      await waitFor(() => remote.stats.tunnels === 0);
      expect(remote.stats.tunnels).toBe(0);
      // A peer that never answers: the tunnel is closed after firstByteMs.
      peers = [{ host: '127.0.0.1', port: (silentPeer.address() as any).port }];
      const silent = await probe(remote.port, Buffer.from([0, 0, 0, 8, 4, 210, 22, 47]));
      expect(silent.accepted).toBe(true);
      expect(silent.closedAfterMs).toBeGreaterThanOrEqual(350);
      expect(silent.closedAfterMs).toBeLessThan(5_000);
      await waitFor(() => remote.stats.tunnels === 0);
      expect(remote.stats.tunnels).toBe(0);
    } finally {
      remote.server.close();
      local.server.close();
      silentPeer.close();
    }
  });

  it('direct: a CancelRequest for a known session reaches PostgreSQL, an unknown one is dropped', async () => {
    const cancelKeys = new CancelKeyRegistry();
    const { server, port } = await gate({ mode: 'direct', cancelKeys });
    try {
      const c = await tlsClient(port, { servername: H1, ca: ca1 });
      c.t.write(startup('kb_user_one', 'kb_one'));
      const first = await firstBytes(c.t);
      const k = first.indexOf(Buffer.from('K'));
      const key = first.subarray(k + 5, k + 13);
      expect(cancelKeys.size).toBe(1);
      const cancel = (keyBytes: Buffer, viaTls: boolean) =>
        new Promise<void>(async (resolve) => {
          const packet = Buffer.concat([Buffer.from([0, 0, 0, 16, 4, 210, 22, 46]), keyBytes]);
          if (viaTls) {
            const t = await tlsClient(port, { servername: H1, ca: ca1 });
            t.t.write(packet);
            t.t.on('close', () => resolve());
          } else {
            const s = netConnect({ host: '127.0.0.1', port }, () => s.write(packet));
            s.on('close', () => resolve());
          }
        });
      pgSeen.length = 0;
      await cancel(key, false);
      await cancel(key, true); // PostgreSQL 17 libpq: the cancel inside TLS
      await cancel(Buffer.from([0, 0, 0, 1, 0, 0, 0, 2]), false);
      for (let i = 0; i < 50 && pgSeen.length < 2; i++) await new Promise((r) => setTimeout(r, 10));
      await new Promise((r) => setTimeout(r, 50));
      expect(pgSeen.map((s) => s.kind)).toEqual(['cancel', 'cancel']);
      expect(pgSeen[0].bytes.subarray(8, 16)).toEqual(key);
      c.t.destroy();
      for (let i = 0; i < 50 && cancelKeys.size > 0; i++) await new Promise((r) => setTimeout(r, 10));
      expect(cancelKeys.size).toBe(0);
    } finally {
      server.close();
    }
  });
});

describe('gate start-up', () => {
  it('refuses a direct listener without its options', () => {
    expect(() =>
      startGate({ mode: 'direct', listenPort: 0, upstreamHost: 'x', upstreamPort: 1, cert: Buffer.alloc(0), key: Buffer.alloc(0), rules: () => null, requireProxyHeader: false } as any),
    ).toThrow();
  });
});
