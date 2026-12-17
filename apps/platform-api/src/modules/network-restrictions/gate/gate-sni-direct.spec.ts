import { execFileSync } from 'child_process';
import { mkdtempSync, readFileSync } from 'fs';
import { createServer as createTcpServer, connect as netConnect, Server, Socket } from 'net';
import { tmpdir } from 'os';
import { join } from 'path';
import { connect as tlsConnect, createSecureContext, TLSSocket } from 'tls';
import { generateProjectCa, issueServerCertificate } from '../../db-certificates/db-cert-openssl';
import { CancelKeyRegistry, DirectLimits } from './gate-direct';
import { DIRECT_MESSAGES, rebuildStartup, startGate } from './gate-server';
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
const SSL_REQUEST = Buffer.from([0, 0, 0, 8, 4, 210, 22, 47]);
const SIG = Buffer.from([0x0d, 0x0a, 0x0d, 0x0a, 0x00, 0x0d, 0x0a, 0x51, 0x55, 0x49, 0x54, 0x0a]);

function proxyV2(ip: number[]): Buffer {
  const body = Buffer.concat([Buffer.from([...ip, 10, 0, 0, 1]), Buffer.from([0xc3, 0x50, 0x14, 0x1d])]);
  const head = Buffer.from([0x21, 0x11, 0, body.length]);
  return Buffer.concat([SIG, head, body]);
}

const startup = (user: string, database: string, extra: Record<string, string> = {}) =>
  rebuildStartup({ kind: 'startup', length: 0, params: { user, database, ...extra }, database, user });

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
  let fakePg: Server;
  let fakePgPort: number;
  const pgSeen: Array<{ kind: 'startup' | 'cancel'; bytes: Buffer }> = [];
  let nextPid = 1000;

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
    tlsState = new GateTlsState({
      version: 1,
      hosts: {
        [H1]: { projectId: P1, database: 'kb_one', roles: ['kb_user_one', 'kb_user_one_readonly'], cert: l1.certPem, key: l1.keyPem },
        [H2]: { projectId: P2, database: 'kb_two', roles: ['kb_user_two'], cert: l2.certPem, key: l2.keyPem },
      },
    });

    // Stand-in PostgreSQL: plaintext; answers a startup with AuthenticationOk, BackendKeyData and ReadyForQuery,
    // then echoes; records cancel requests.
    fakePg = createTcpServer((sock) => {
      sock.once('data', (b) => {
        if (b.readUInt32BE(4) === 80877102) {
          pgSeen.push({ kind: 'cancel', bytes: Buffer.from(b) });
          return sock.end();
        }
        pgSeen.push({ kind: 'startup', bytes: Buffer.from(b) });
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

  function gate(opts: { mode?: 'pooled' | 'direct'; rules?: any; limits?: DirectLimits; allowNew?: () => any; requireProxy?: boolean; trusted?: string[]; cancelKeys?: CancelKeyRegistry }) {
    const server = startGate({
      mode: opts.mode,
      listenPort: 0,
      listenHost: '127.0.0.1',
      upstreamHost: '127.0.0.1',
      upstreamPort: fakePgPort,
      cert: shared.cert,
      key: shared.key,
      rules: () => (opts.rules === undefined ? OPEN_RULES : opts.rules),
      tls: () => tlsState,
      requireProxyHeader: opts.requireProxy ?? false,
      proxyTrustedCidrs: opts.trusted,
      direct:
        opts.mode === 'direct'
          ? { limits: opts.limits ?? new DirectLimits(5, 40), cancelKeys: opts.cancelKeys ?? new CancelKeyRegistry(), allowNew: opts.allowNew ?? (() => ({ ok: true })) }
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

      for (const [user, db] of [['kb_user_one', 'kb_two'], ['kb_user_two', 'kb_two'], ['postgres', 'postgres'], ['postgres', 'kb_one']]) {
        const c = await tlsClient(port, { servername: H1, ca: ca1 });
        c.t.write(startup(user, db));
        expect(errorText(await firstBytes(c.t))).toContain(DIRECT_MESSAGES.mismatch);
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
