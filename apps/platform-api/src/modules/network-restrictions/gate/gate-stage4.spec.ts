import { execFileSync } from 'child_process';
import { mkdtempSync, readFileSync } from 'fs';
import { createServer as createTcpServer, connect as netConnect, Server, Socket } from 'net';
import { tmpdir } from 'os';
import { join } from 'path';
import { connect as tlsConnect, TLSSocket } from 'tls';
import { generateProjectCa, issueServerCertificate } from '../../db-certificates/db-cert-openssl';
import { BackendKeyScanner, CancelKeyRegistry, DirectLimits } from './gate-direct';
import { decide } from './gate-rules';
import { negotiateProtocol, ProtocolVersions } from './gate-scram';
import { rebuildStartup, startGate } from './gate-server';
import { GateTlsState } from './gate-tls';
import { parseStartupPacket } from './pg-startup';
import { parseProxyHeader, PeerNonces, peerHeaderKey, signedPeerHeader, verifyPeerHeader } from './proxy-protocol';

/**
 * Stage 4 of the database TLS plan: the public pooled port behind the gate. Protocol 3.2 and long cancel keys,
 * sslnegotiation=direct, the pooler's unix socket, PROXY headers through the switch of the balancer's setting, signed
 * headers between gates, and the address rules' report mode. Real PostgreSQL, PgBouncer and clients are in
 * gate-stage4.pgbouncer.spec.ts.
 */

const SIG = Buffer.from([0x0d, 0x0a, 0x0d, 0x0a, 0x00, 0x0d, 0x0a, 0x51, 0x55, 0x49, 0x54, 0x0a]);
const SSL_REQUEST = Buffer.from([0, 0, 0, 8, 4, 210, 22, 47]);
const V3_2 = (3 << 16) | 2;

function proxyV2(ip: number[], cmd = 1): Buffer {
  if (cmd === 0) return Buffer.concat([SIG, Buffer.from([0x20, 0x00, 0, 0])]);
  const body = Buffer.concat([Buffer.from([...ip, 10, 0, 0, 1]), Buffer.from([0xc3, 0x50, 0x19, 0x20])]);
  return Buffer.concat([SIG, Buffer.from([0x21, 0x11, 0, body.length]), body]);
}

function cancelPacket(key: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(8 + key.length, 0);
  head.writeUInt32BE(80877102, 4);
  return Buffer.concat([head, key]);
}

const msg = (type: string, body: Buffer) => {
  const head = Buffer.alloc(5);
  head.write(type, 0, 'ascii');
  head.writeUInt32BE(body.length + 4, 1);
  return Buffer.concat([head, body]);
};

describe('protocol 3.2 and long cancel keys', () => {
  it('accepts a 3.x startup and keeps its version when it is replayed', () => {
    const sent = rebuildStartup({ params: { user: 'u', database: 'd' }, version: V3_2 });
    const r = parseStartupPacket(sent);
    expect(r).toMatchObject({ ok: true, packet: { kind: 'startup', version: V3_2, user: 'u', database: 'd' } });
    expect(rebuildStartup((r as any).packet).equals(sent)).toBe(true);
    // Protocol 2 and 4 are still refused.
    for (const v of [2 << 16, 4 << 16]) {
      const b = Buffer.from(sent);
      b.writeUInt32BE(v, 4);
      expect(parseStartupPacket(b)).toMatchObject({ ok: false, needMore: false });
    }
  });

  it('accepts cancel requests with keys of 4 to 256 bytes', () => {
    for (const n of [4, 32, 256]) {
      const p = cancelPacket(Buffer.alloc(4 + n, 7));
      expect(parseStartupPacket(p)).toEqual({ ok: true, packet: { kind: 'cancel', length: 8 + 4 + n } });
      expect(parseStartupPacket(p.subarray(0, p.length - 1))).toEqual({ ok: false, needMore: true });
    }
    expect(parseStartupPacket(cancelPacket(Buffer.alloc(4 + 257)))).toMatchObject({ ok: false, needMore: false });
    expect(parseStartupPacket(cancelPacket(Buffer.alloc(4 + 3)))).toMatchObject({ ok: false, needMore: false });
  });

  it('routes a long key: the registry and the scanner take the whole key', () => {
    const key = Buffer.concat([Buffer.from([0, 0, 4, 1]), Buffer.alloc(32, 9)]);
    const registry = new CancelKeyRegistry();
    registry.register(key, { host: 'pg', port: 5432 });
    expect(registry.lookup(cancelPacket(key))).toEqual({ host: 'pg', port: 5432 });
    expect(registry.lookup(cancelPacket(Buffer.concat([key.subarray(0, 35), Buffer.from([1])])))).toBeNull();
    const keys: Buffer[] = [];
    const versions: number[] = [];
    const sc = new BackendKeyScanner({ onKey: (k) => keys.push(k), onNegotiate: (v) => versions.push(v) });
    sc.on('data', () => undefined);
    const v = Buffer.alloc(8);
    v.writeUInt32BE(196608, 0);
    sc.write(Buffer.concat([msg('v', v), msg('R', Buffer.alloc(4)), msg('K', key), msg('Z', Buffer.from('I'))]));
    expect(keys).toEqual([key]);
    expect(versions).toEqual([196608]);
  });

  it("the mock negotiates as PostgreSQL does, and learns the server's newest minor", () => {
    expect(negotiateProtocol({ user: 'u' })).toBeNull();
    // PostgreSQL 16/17 asked for 3.2: NegotiateProtocolVersion naming 3.0 and no options.
    expect(negotiateProtocol({ user: 'u' }, V3_2, 0)).toEqual(msg('v', Buffer.from([0, 3, 0, 0, 0, 0, 0, 0])));
    // PostgreSQL 18 asked for 3.2: nothing to negotiate.
    expect(negotiateProtocol({ user: 'u' }, V3_2, 2)).toBeNull();
    expect(negotiateProtocol({ user: 'u', '_pq_.x': '1' }, V3_2, 2)).toEqual(msg('v', Buffer.from('\0\x03\0\x02\0\0\0\x01_pq_.x\0', 'latin1')));
    const p = new ProtocolVersions();
    p.observe(V3_2, 196608);
    expect(p.newestMinor).toBe(0);
    p.observe(V3_2, null);
    expect(p.newestMinor).toBe(2);
    // A 3.0 startup with options says nothing about newer minors.
    p.observe(196608, 196608);
    expect(p.newestMinor).toBe(2);
  });
});

describe('signed peer headers', () => {
  const key = peerHeaderKey(Buffer.from('shared secret'));

  it('carries the client address, parses as a PROXY header and verifies once', () => {
    const h = signedPeerHeader(key, { ip: '203.0.113.5', port: 40000 });
    expect(parseProxyHeader(Buffer.concat([h, Buffer.from('x')]))).toEqual({ ok: true, header: { kind: 'local', length: h.length } });
    const nonces = new PeerNonces();
    expect(verifyPeerHeader(h, key, nonces)).toEqual({ ok: true, client: { ip: '203.0.113.5', port: 40000 } });
    expect(verifyPeerHeader(h, key, nonces)).toEqual({ ok: false, error: 'peer header replayed' });
    expect(verifyPeerHeader(signedPeerHeader(key, null), key, nonces)).toEqual({ ok: true, client: null });
    expect(verifyPeerHeader(signedPeerHeader(key, { ip: '2001:db8:0:0:0:0:0:1', port: 1 }), key, nonces)).toMatchObject({ ok: true });
  });

  it('refuses another key, a changed byte, an old header and a balancer header', () => {
    const nonces = new PeerNonces();
    const h = signedPeerHeader(key, { ip: '203.0.113.5', port: 40000 });
    expect(verifyPeerHeader(h, peerHeaderKey(Buffer.from('other')), nonces)).toMatchObject({ ok: false });
    const changed = Buffer.from(h);
    changed[h.length - 40] ^= 1; // inside the address
    expect(verifyPeerHeader(changed, key, nonces)).toMatchObject({ ok: false, error: 'peer header signature does not match' });
    expect(verifyPeerHeader(signedPeerHeader(key, { ip: '203.0.113.5', port: 1 }, Date.now() - 60_000), key, nonces)).toMatchObject({
      ok: false,
      error: 'peer header too old',
    });
    expect(verifyPeerHeader(proxyV2([203, 0, 113, 5]), key, nonces)).toMatchObject({ ok: false });
  });

  it('says which rule refused', () => {
    const rules = { version: 1 as const, generatedAt: '', tlsRequiredEverywhere: true, databases: { r: { allowedCidrs: ['203.0.113.0/24'], tlsRequired: true } } };
    expect(decide(rules, { database: 'r', clientIp: null, tls: true })).toMatchObject({ allow: false, reason: 'address' });
    expect(decide(rules, { database: 'open', clientIp: null, tls: false })).toMatchObject({ allow: false, reason: 'tls' });
  });
});

let haveOpenssl = true;
try {
  execFileSync('openssl', ['version'], { stdio: 'ignore' });
} catch {
  haveOpenssl = false;
}

(haveOpenssl ? describe : describe.skip)('stage 4 over sockets', () => {
  const SUFFIX = 'db.example.test';
  const P1 = '44444444-4444-4444-8444-444444444444';
  const H1 = `${P1}.${SUFFIX}`;
  let shared: { cert: Buffer; key: Buffer };
  let tlsState: GateTlsState;
  let ca1: string;
  /** A stand-in pooler on a unix socket: plaintext, records what arrives, answers a startup with "R". */
  let pooler: Server;
  let poolerPath: string;
  const poolerSeen: Buffer[] = [];
  /** A stand-in PostgreSQL for the direct listener: answers with a 3.2-length key when asked for 3.2. */
  let fakePg: Server;
  let fakePgPort: number;
  const pgSeen: Buffer[] = [];
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const waitFor = async (cond: () => boolean, ms = 2000) => {
    for (let i = 0; i < ms / 10 && !cond(); i++) await sleep(10);
  };
  const secret = Buffer.from('replicas share this');

  const RULES = {
    version: 1 as const,
    generatedAt: '',
    tlsRequiredEverywhere: true,
    databases: { locked: { allowedCidrs: ['203.0.113.0/24'], tlsRequired: true }, kb_one: { allowedCidrs: ['203.0.113.0/24'], tlsRequired: true } },
  };

  beforeAll(async () => {
    const dir = mkdtempSync(join(tmpdir(), 'gate-s4-'));
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=db.example.test', '-days', '1', '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem')], { stdio: 'ignore' });
    shared = { cert: readFileSync(join(dir, 'c.pem')), key: readFileSync(join(dir, 'k.pem')) };
    const c1 = await generateProjectCa(H1, P1);
    ca1 = c1.certPem;
    const l1 = await issueServerCertificate(H1, c1);
    tlsState = new GateTlsState({ version: 1, hosts: { [H1]: { projectId: P1, database: 'kb_one', roles: ['kb_user_one'], cert: l1.certPem, key: l1.keyPem } } });

    poolerPath = join(dir, '.s.PGSQL.6432');
    pooler = createTcpServer((sock) => {
      sock.on('error', () => undefined);
      sock.on('data', (d) => {
        poolerSeen.push(Buffer.from(d));
        if (d.length >= 8 && d.readUInt32BE(4) === 80877102) return sock.end();
        sock.write('R');
      });
    });
    await new Promise<void>((r) => pooler.listen(poolerPath, () => r()));

    fakePg = createTcpServer((sock) => {
      sock.on('error', () => undefined);
      sock.once('data', (b) => {
        pgSeen.push(Buffer.from(b));
        if (b.readUInt32BE(4) === 80877102) return sock.end();
        const parsed = parseStartupPacket(b) as any;
        const long = parsed.ok && parsed.packet.version === V3_2;
        const key = Buffer.concat([Buffer.from([0, 0, 7, 7]), Buffer.alloc(long ? 32 : 4, 0xab)]);
        sock.write(Buffer.concat([msg('R', Buffer.alloc(4)), msg('K', key), msg('Z', Buffer.from('I'))]));
        sock.on('data', (d) => sock.write(d));
      });
    });
    await new Promise<void>((r) => fakePg.listen(0, '127.0.0.1', () => r()));
    fakePgPort = (fakePg.address() as any).port;
  });
  afterAll(() => {
    pooler.close();
    fakePg.close();
  });

  type GateOver = {
    mode?: 'pooled' | 'direct';
    requireProxy?: boolean;
    trusted?: string[];
    addressRules?: 'enforce' | 'report';
    rules?: any;
    allowNew?: () => any;
    tunnelTo?: () => number;
    peerHeaders?: { key: Buffer; accept?: boolean };
    log?: (l: string) => void;
    cancelKeys?: CancelKeyRegistry;
  };
  async function gate(o: GateOver) {
    const server = startGate({
      mode: o.mode,
      listenPort: 0,
      listenHost: '127.0.0.1',
      upstreamHost: '127.0.0.1',
      upstreamPort: o.mode === 'direct' ? fakePgPort : 1,
      upstreamSocket: o.mode === 'direct' ? undefined : poolerPath,
      cert: shared.cert,
      key: shared.key,
      rules: () => o.rules ?? RULES,
      tls: () => tlsState,
      requireProxyHeader: o.requireProxy ?? false,
      proxyTrustedCidrs: o.trusted ?? ['127.0.0.1/32'],
      addressRules: o.addressRules,
      peerHeaders: o.peerHeaders,
      direct:
        o.mode === 'direct'
          ? { limits: new DirectLimits({}), cancelKeys: o.cancelKeys ?? new CancelKeyRegistry(), allowNew: o.allowNew ?? (() => ({ ok: true })), mockSecret: secret }
          : undefined,
      tunnel: o.tunnelTo ? { peers: () => [{ host: '127.0.0.1', port: o.tunnelTo!() }], max: 16 } : undefined,
      log: o.log,
    });
    await new Promise<void>((r) => server.on('listening', () => r()));
    return { server, port: (server.address() as any).port as number };
  }

  /**
   * One client: optional PROXY prefix, then TLS (SSLRequest, or direct negotiation with `direct`), then a startup.
   * Resolves with "R" (reached the pooler or PostgreSQL), the error text, or "closed".
   */
  function attempt(
    port: number,
    o: { prefix?: Buffer; database?: string; user?: string; direct?: boolean; alpn?: string[] | null; servername?: string; version?: number; keep?: boolean } = {},
  ): Promise<{ result: string; t?: TLSSocket; raw: Socket; bytes: Buffer }> {
    return new Promise((resolve) => {
      let bytes = Buffer.alloc(0);
      let done = false;
      const finish = (result: string, t?: TLSSocket) => {
        if (done) return;
        done = true;
        if (!o.keep) {
          t?.destroy();
          raw.destroy();
        }
        resolve({ result, t, raw, bytes });
      };
      const startTls = () => {
        const t = tlsConnect(
          {
            socket: raw,
            servername: o.servername,
            rejectUnauthorized: false,
            ALPNProtocols: o.alpn === null ? undefined : (o.alpn ?? ['postgresql']),
          },
          () => t.write(rebuildStartup({ params: { user: o.user ?? 'kb_user_one', database: o.database ?? 'open' }, version: o.version })),
        );
        t.on('error', () => finish('closed'));
        t.on('data', (d) => {
          bytes = Buffer.concat([bytes, d]);
          if (bytes[0] === 0x45) return finish(`error:${bytes.toString('utf8')}`, t);
          if (bytes[0] === 0x52 || bytes.toString() === 'R') finish('R', t);
        });
        t.on('close', () => finish('closed', t));
      };
      const raw = netConnect({ host: '127.0.0.1', port }, () => {
        if (o.direct) {
          if (o.prefix) raw.write(o.prefix);
          return startTls();
        }
        raw.write(Buffer.concat([o.prefix ?? Buffer.alloc(0), SSL_REQUEST]));
        raw.once('data', (b) => (b.toString() === 'S' ? startTls() : finish(`answer ${b.toString()}`)));
      });
      raw.on('error', () => finish('closed'));
      raw.on('close', () => finish('closed'));
      setTimeout(() => finish('timeout'), 4_000);
    });
  }

  it('pooled over the unix socket: plaintext startup with the client\'s protocol version; a long cancel key passes whole', async () => {
    const { server, port } = await gate({});
    try {
      poolerSeen.length = 0;
      expect((await attempt(port, { version: V3_2 })).result).toBe('R');
      expect(parseStartupPacket(poolerSeen[0])).toMatchObject({ ok: true, packet: { version: V3_2, database: 'open' } });
      const cancel = cancelPacket(Buffer.concat([Buffer.from([0, 0, 9, 9]), Buffer.alloc(32, 0xcd)]));
      poolerSeen.length = 0;
      const s = netConnect({ host: '127.0.0.1', port }, () => s.write(cancel));
      s.on('error', () => undefined);
      await waitFor(() => poolerSeen.length > 0);
      expect(Buffer.concat(poolerSeen).equals(cancel)).toBe(true);
    } finally {
      server.close();
    }
  });

  it('sslnegotiation=direct: TLS first with ALPN "postgresql", SNI picks the project certificate; no ALPN is refused', async () => {
    const { server, port } = await gate({});
    try {
      expect((await attempt(port, { direct: true })).result).toBe('R');
      const sni = await attempt(port, { direct: true, servername: H1, database: 'kb_one', keep: true, prefix: proxyV2([203, 0, 113, 5]) });
      expect(sni.result).toBe('R');
      expect((sni.t!.getPeerCertificate() as any).subject.CN).toBe(H1);
      sni.t!.destroy();
      const verified = await new Promise<string>((resolve) => {
        const t = tlsConnect({ host: '127.0.0.1', port, servername: H1, ca: ca1, ALPNProtocols: ['postgresql'] }, () => resolve('verified'));
        t.on('error', (e) => resolve(e.message));
      });
      expect(verified).toBe('verified');
      expect((await attempt(port, { direct: true, alpn: null })).result).toContain('ALPN');
      expect((await attempt(port, { direct: true, alpn: ['http/1.1'] })).result).toBe('closed');
    } finally {
      server.close();
    }
  });

  it('direct listener: sslnegotiation=direct and protocol 3.2 with a 32-byte cancel key, routed to PostgreSQL', async () => {
    const cancelKeys = new CancelKeyRegistry();
    const { server, port } = await gate({ mode: 'direct', cancelKeys, rules: { ...RULES, databases: {} } });
    try {
      pgSeen.length = 0;
      const c = await attempt(port, { direct: true, servername: H1, database: 'kb_one', version: V3_2, keep: true });
      expect(c.result).toBe('R');
      await waitFor(() => c.bytes.includes(Buffer.from('Z')));
      const k = c.bytes.indexOf(Buffer.from('K'));
      const key = c.bytes.subarray(k + 5, k + 1 + c.bytes.readUInt32BE(k + 1));
      expect(key.length).toBe(36);
      expect(cancelKeys.size).toBe(1);
      pgSeen.length = 0;
      const s = netConnect({ host: '127.0.0.1', port }, () => s.write(cancelPacket(key)));
      s.on('error', () => undefined);
      await waitFor(() => pgSeen.length > 0);
      expect(pgSeen[0].equals(cancelPacket(key))).toBe(true);
      c.t!.destroy();
    } finally {
      server.close();
    }
  });

  it('the switch, phase "off" (PG_GATE_REQUIRE_PROXY=false, trusted balancer set): both balancer settings are served at once', async () => {
    const { server, port } = await gate({ requireProxy: false });
    try {
      // The old balancer setting (no header) and the new one (a header) side by side, as during the change.
      const [plain, proxied] = await Promise.all([attempt(port, { keep: true }), attempt(port, { prefix: proxyV2([198, 51, 100, 9]), keep: true })]);
      expect([plain.result, proxied.result]).toEqual(['R', 'R']);
      // Both stay usable while the other kind keeps arriving.
      plain.t!.write('x');
      proxied.t!.write('y');
      await sleep(50);
      expect((await attempt(port, { prefix: proxyV2([203, 0, 113, 7]) })).result).toBe('R');
      plain.t!.destroy();
      proxied.t!.destroy();
      // Without a header the address is unknown: a database with an address list is refused, never let through.
      expect((await attempt(port, { database: 'locked' })).result).toContain('an unknown address');
      expect((await attempt(port, { database: 'locked', prefix: proxyV2([203, 0, 113, 7]) })).result).toBe('R');
      expect((await attempt(port, { database: 'locked', prefix: proxyV2([198, 51, 100, 9]) })).result).toContain('198.51.100.9');
    } finally {
      server.close();
    }
  });

  it('the switch, phase "on" (PG_GATE_REQUIRE_PROXY=true): no header is refused; the balancer\'s LOCAL health check is quiet', async () => {
    const lines: string[] = [];
    const { server, port } = await gate({ requireProxy: true, log: (l) => lines.push(l) });
    try {
      expect((await attempt(port)).result).toBe('closed');
      expect((await attempt(port, { prefix: proxyV2([203, 0, 113, 7]), database: 'locked' })).result).toBe('R');
      // LOCAL: the balancer's own connection, no client: allowed for open databases, refused for listed ones.
      expect((await attempt(port, { prefix: proxyV2([], 0) })).result).toBe('R');
      expect((await attempt(port, { prefix: proxyV2([], 0), database: 'locked' })).result).toContain('an unknown address');
      lines.length = 0;
      for (let i = 0; i < 5; i++) {
        await new Promise<void>((resolve) => {
          const s = netConnect({ host: '127.0.0.1', port }, () => s.end(proxyV2([], 0)));
          s.on('error', () => undefined);
          s.on('close', () => resolve());
        });
      }
      // And a plain TCP check (connect, close).
      await new Promise<void>((resolve) => {
        const s = netConnect({ host: '127.0.0.1', port }, () => s.end());
        s.on('close', () => resolve());
      });
      await sleep(50);
      expect(lines).toEqual([]);
    } finally {
      server.close();
    }
  });

  it('a header is believed only from the trusted balancer: from anyone else (or with none configured) it is refused', async () => {
    for (const trusted of [[], ['10.9.9.9/32']]) {
      const { server, port } = await gate({ requireProxy: false, trusted });
      try {
        expect((await attempt(port, { prefix: proxyV2([203, 0, 113, 7]), database: 'locked' })).result).toBe('closed');
        expect((await attempt(port, { prefix: Buffer.from('PROXY TCP4 203.0.113.7 10.0.0.1 5000 6432\r\n'), database: 'locked' })).result).toBe('closed');
        // No header: as before (unknown address).
        expect((await attempt(port)).result).toBe('R');
      } finally {
        server.close();
      }
    }
  });

  it('report mode: an address refusal is logged and let through; the TLS requirement still holds', async () => {
    const lines: string[] = [];
    const { server, port } = await gate({ addressRules: 'report', log: (l) => lines.push(l) });
    try {
      expect((await attempt(port, { database: 'locked' })).result).toBe('R');
      expect((await attempt(port, { database: 'locked', prefix: proxyV2([198, 51, 100, 9]) })).result).toBe('R');
      expect(lines.filter((l) => l.includes('would refuse')).map((l) => l.split(' ')[3])).toEqual(['unknown', '198.51.100.9']);
      // Plaintext to the pooler is refused in either mode (the unix socket does not ask for TLS; the gate does).
      const plain = await new Promise<string>((resolve) => {
        const s = netConnect({ host: '127.0.0.1', port }, () => s.write(rebuildStartup({ params: { user: 'u', database: 'open' } })));
        s.on('data', (d) => resolve(d.toString('utf8')));
        s.on('error', () => resolve('closed'));
      });
      expect(plain).toContain('requires an encrypted connection');
    } finally {
      server.close();
    }
  });

  it('a tunnel checks the balancer\'s header and signs the address for the peer port, which believes nothing else', async () => {
    const key = peerHeaderKey(secret);
    const local = await gate({ mode: 'direct', requireProxy: false, trusted: [], peerHeaders: { key, accept: true } });
    const remote = await gate({
      mode: 'direct',
      requireProxy: false,
      trusted: ['127.0.0.1/32'],
      allowNew: () => ({ ok: false, reason: 'other node' }),
      tunnelTo: () => local.port,
      peerHeaders: { key },
    });
    try {
      // The address reaches the peer: refused there by kb_one's list, by name, or let in.
      const refused = await attempt(remote.port, { prefix: proxyV2([198, 51, 100, 9]), servername: H1, database: 'kb_one' });
      expect(refused.result).toContain('198.51.100.9');
      expect((await attempt(remote.port, { prefix: proxyV2([203, 0, 113, 5]), servername: H1, database: 'kb_one' })).result).toBe('R');
      expect((await attempt(remote.port, { prefix: proxyV2([203, 0, 113, 5]), servername: H1, database: 'kb_one', direct: true })).result).toBe('R');
      // A header from an untrusted sender is stopped at the first gate.
      const untrusted = await gate({ mode: 'direct', trusted: ['10.9.9.9/32'], allowNew: () => ({ ok: false, reason: 'x' }), tunnelTo: () => local.port, peerHeaders: { key } });
      expect((await attempt(untrusted.port, { prefix: proxyV2([203, 0, 113, 5]), servername: H1, database: 'kb_one' })).result).toBe('closed');
      untrusted.server.close();
      // The peer port refuses a balancer-style header, a header signed with another key, and a replayed one.
      expect((await attempt(local.port, { prefix: proxyV2([203, 0, 113, 5]), servername: H1, database: 'kb_one' })).result).toBe('closed');
      const forged = signedPeerHeader(peerHeaderKey(Buffer.from('guess')), { ip: '203.0.113.5', port: 1 });
      expect((await attempt(local.port, { prefix: forged, servername: H1, database: 'kb_one' })).result).toBe('closed');
      const good = signedPeerHeader(key, { ip: '203.0.113.5', port: 1 });
      expect((await attempt(local.port, { prefix: good, servername: H1, database: 'kb_one' })).result).toBe('R');
      expect((await attempt(local.port, { prefix: good, servername: H1, database: 'kb_one' })).result).toBe('closed');
      // Without a header (the balancer's PROXY still off) the connection passes as before, address unknown.
      expect((await attempt(remote.port, { servername: H1, database: 'kb_one' })).result).toContain('an unknown address');
    } finally {
      remote.server.close();
      local.server.close();
    }
  });

  it('today\'s settings (no trusted balancer, no header required) pass tunnelled bytes on unread', async () => {
    const local = await gate({ mode: 'direct', requireProxy: false, trusted: [], rules: { ...RULES, databases: {} }, peerHeaders: { key: peerHeaderKey(secret), accept: true } });
    const seen: Buffer[] = [];
    // A peer that records what the tunnel sends.
    const recorder = createTcpServer((s) => {
      s.on('data', (d) => seen.push(Buffer.from(d)));
      s.on('error', () => undefined);
    });
    await new Promise<void>((r) => recorder.listen(0, '127.0.0.1', () => r()));
    const remote = await gate({
      mode: 'direct',
      requireProxy: false,
      trusted: [],
      allowNew: () => ({ ok: false, reason: 'other node' }),
      tunnelTo: () => (recorder.address() as any).port,
      peerHeaders: { key: peerHeaderKey(secret) },
    });
    try {
      const s = netConnect({ host: '127.0.0.1', port: remote.port }, () => s.write(SSL_REQUEST));
      s.on('error', () => undefined);
      await waitFor(() => seen.length > 0);
      expect(Buffer.concat(seen).equals(SSL_REQUEST)).toBe(true);
      s.destroy();
    } finally {
      remote.server.close();
      local.server.close();
      recorder.close();
    }
  });
});
