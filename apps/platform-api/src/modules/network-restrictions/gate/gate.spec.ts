import { execFileSync } from 'child_process';
import { mkdtempSync, readFileSync } from 'fs';
import { createServer as createTcpServer, connect as netConnect, Server } from 'net';
import { tmpdir } from 'os';
import { join } from 'path';
import { connect as tlsConnect, TLSSocket, createSecureContext } from 'tls';
import { buildGateRules, decide, parseGateRules } from './gate-rules';
import { errorResponse, parseStartupPacket } from './pg-startup';
import { parseProxyHeader } from './proxy-protocol';
import { rebuildStartup, startGate } from './gate-server';

const SIG = Buffer.from([0x0d, 0x0a, 0x0d, 0x0a, 0x00, 0x0d, 0x0a, 0x51, 0x55, 0x49, 0x54, 0x0a]);

function v2(opts: { cmd?: number; fam?: number; addr: number[]; port?: number; tlv?: number }): Buffer {
  const addrBlock = Buffer.from(opts.addr);
  const ports = Buffer.alloc(4);
  ports.writeUInt16BE(opts.port ?? 50000, 0);
  ports.writeUInt16BE(6432, 2);
  const tlv = Buffer.alloc(opts.tlv ?? 0);
  const body = Buffer.concat([addrBlock, ports, tlv]);
  const head = Buffer.alloc(4);
  head[0] = 0x20 | (opts.cmd ?? 1);
  head[1] = ((opts.fam ?? 1) << 4) | 1;
  head.writeUInt16BE(body.length, 2);
  return Buffer.concat([SIG, head, body]);
}

function startup(params: Record<string, string>): Buffer {
  return rebuildStartup({ kind: 'startup', length: 0, params, database: params.database ?? params.user, user: params.user });
}

describe('parseProxyHeader', () => {
  it('reads a v2 IPv4 header and leaves the payload', () => {
    const h = v2({ addr: [203, 0, 113, 7, 10, 0, 0, 1], port: 41000 });
    const r = parseProxyHeader(Buffer.concat([h, Buffer.from('rest')]));
    expect(r).toEqual({ ok: true, header: { kind: 'proxied', sourceIp: '203.0.113.7', sourcePort: 41000, length: h.length } });
  });

  it('reads v2 IPv6, maps ::ffff:a.b.c.d to IPv4, and skips TLVs', () => {
    const src = [0x20, 0x01, 0x0d, 0xb8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1];
    const dst = Array(16).fill(0);
    expect(parseProxyHeader(v2({ fam: 2, addr: [...src, ...dst], tlv: 7 }))).toMatchObject({ ok: true, header: { sourceIp: '2001:db8:0:0:0:0:0:1' } });
    const mapped = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff, 198, 51, 100, 9];
    expect(parseProxyHeader(v2({ fam: 2, addr: [...mapped, ...dst] }))).toMatchObject({ ok: true, header: { sourceIp: '198.51.100.9' } });
  });

  it('treats LOCAL and UNSPEC as no client address', () => {
    expect(parseProxyHeader(v2({ cmd: 0, addr: [] }))).toMatchObject({ ok: true, header: { kind: 'local' } });
    expect(parseProxyHeader(v2({ fam: 0, addr: [] }))).toMatchObject({ ok: true, header: { kind: 'local' } });
  });

  it('asks for more bytes on a partial header', () => {
    const h = v2({ addr: [1, 2, 3, 4, 5, 6, 7, 8] });
    for (const n of [1, 5, 12, 15, h.length - 1]) expect(parseProxyHeader(h.subarray(0, n))).toEqual({ ok: false, needMore: true });
  });

  it('reads v1 lines', () => {
    const line = Buffer.from('PROXY TCP4 192.0.2.10 10.0.0.1 51234 6432\r\nX');
    expect(parseProxyHeader(line)).toEqual({ ok: true, header: { kind: 'proxied', sourceIp: '192.0.2.10', sourcePort: 51234, length: line.length - 1 } });
    expect(parseProxyHeader(Buffer.from('PROXY UNKNOWN\r\n'))).toMatchObject({ ok: true, header: { kind: 'local' } });
    expect(parseProxyHeader(Buffer.from('PROXY TCP4 192.0.2.10'))).toEqual({ ok: false, needMore: true });
  });

  it('refuses anything else', () => {
    for (const b of [
      Buffer.from([0, 0, 0, 8, 4, 210, 22, 47]), // an SSLRequest with no header
      Buffer.from('PROXY TCP4 not-an-ip 10.0.0.1 1 2\r\n'),
      Buffer.from('PROXY TCP4 1.2.3.4 10.0.0.1 99999 2\r\n'),
      Buffer.from(`PROXY ${'x'.repeat(120)}`),
      v2({ addr: [1, 2, 3] }),
      Buffer.concat([SIG, Buffer.from([0x31, 0x11, 0, 12]), Buffer.alloc(12)]),
    ]) {
      expect(parseProxyHeader(b)).toMatchObject({ ok: false, needMore: false });
    }
  });
});

describe('parseStartupPacket', () => {
  it('recognises SSLRequest, GSSENCRequest, CancelRequest and direct TLS', () => {
    const req = (code: number, len = 8) => {
      const b = Buffer.alloc(len);
      b.writeUInt32BE(len, 0);
      b.writeUInt32BE(code, 4);
      return b;
    };
    expect(parseStartupPacket(req(80877103))).toEqual({ ok: true, packet: { kind: 'ssl', length: 8 } });
    expect(parseStartupPacket(req(80877104))).toEqual({ ok: true, packet: { kind: 'gssenc', length: 8 } });
    expect(parseStartupPacket(req(80877102, 16))).toEqual({ ok: true, packet: { kind: 'cancel', length: 16 } });
    expect(parseStartupPacket(Buffer.from([0x16, 3, 1]))).toEqual({ ok: true, packet: { kind: 'direct_tls' } });
  });

  it('reads database and user, defaulting the database to the user', () => {
    expect(parseStartupPacket(startup({ user: 'u1', database: 'proj_db', application_name: 'psql' }))).toMatchObject({
      ok: true,
      packet: { kind: 'startup', user: 'u1', database: 'proj_db' },
    });
    expect(parseStartupPacket(startup({ user: 'owner' }))).toMatchObject({ ok: true, packet: { database: 'owner' } });
  });

  it('waits for the whole packet and refuses broken ones', () => {
    const s = startup({ user: 'u', database: 'd' });
    expect(parseStartupPacket(s.subarray(0, s.length - 2))).toEqual({ ok: false, needMore: true });
    const noUser = startup({ database: 'd' } as any);
    expect(parseStartupPacket(noUser)).toMatchObject({ ok: false, needMore: false });
    const big = Buffer.alloc(8);
    big.writeUInt32BE(1_000_000, 0);
    big.writeUInt32BE(196608, 4);
    expect(parseStartupPacket(big)).toMatchObject({ ok: false, needMore: false });
    const v2proto = Buffer.from(s);
    v2proto.writeUInt32BE(131072, 4);
    expect(parseStartupPacket(v2proto)).toMatchObject({ ok: false, needMore: false });
    const unterminated = Buffer.from(s);
    unterminated[unterminated.length - 1] = 0x41;
    expect(parseStartupPacket(unterminated)).toMatchObject({ ok: false, needMore: false });
  });

  it('builds an ErrorResponse a client can read', () => {
    const e = errorResponse('28000', 'nope');
    expect(e[0]).toBe(0x45);
    expect(e.readUInt32BE(1)).toBe(e.length - 1);
    expect(e.toString('utf8')).toContain('C28000\0Mnope\0');
  });
});

describe('gate rules', () => {
  const rules = buildGateRules(
    [
      { dbName: 'locked', networkRestriction: { enabled: true, allowedCidrs: ['203.0.113.0/24', 'garbage', '2001:db8::/32'], tlsRequired: true } },
      { dbName: 'tlsonly', networkRestriction: { enabled: true, allowedCidrs: [], tlsRequired: true } },
      { dbName: 'off', networkRestriction: { enabled: false, allowedCidrs: ['1.1.1.1/32'], tlsRequired: true } },
      { dbName: 'offplain', networkRestriction: { enabled: false, allowedCidrs: ['1.1.1.1/32'], tlsRequired: false } },
      { dbName: 'open', networkRestriction: null },
    ],
    { tlsRequiredEverywhere: false, now: new Date(0) },
  );

  it('lists projects with an address list or a TLS requirement and drops malformed ranges', () => {
    expect(Object.keys(rules.databases)).toEqual(['locked', 'tlsonly', 'off']);
    expect(rules.databases.locked.allowedCidrs).toEqual(['203.0.113.0/24', '2001:db8::/32']);
  });

  it('keeps the TLS requirement when the address list is off, and ignores the saved addresses', () => {
    expect(rules.databases.off).toEqual({ allowedCidrs: [], tlsRequired: true });
    expect(decide(rules, { database: 'off', clientIp: '9.9.9.9', tls: true })).toEqual({ allow: true });
    expect(decide(rules, { database: 'off', clientIp: '9.9.9.9', tls: false }).allow).toBe(false);
    expect(decide(rules, { database: 'offplain', clientIp: '9.9.9.9', tls: false })).toEqual({ allow: true });
  });

  it('round-trips through the file and refuses a damaged file', () => {
    expect(parseGateRules(JSON.stringify(rules))).toEqual(rules);
    expect(parseGateRules('{')).toBeNull();
    expect(parseGateRules(JSON.stringify({ version: 2, databases: {} }))).toBeNull();
    expect(parseGateRules(JSON.stringify({ version: 1, databases: { x: { allowedCidrs: ['1.2.3.4/99'] } } }))).toBeNull();
  });

  it('decides on address, TLS and unknown addresses', () => {
    expect(decide(rules, { database: 'locked', clientIp: '203.0.113.9', tls: true })).toEqual({ allow: true });
    expect(decide(rules, { database: 'locked', clientIp: '2001:db8:0:0:0:0:0:1', tls: true })).toEqual({ allow: true });
    expect(decide(rules, { database: 'locked', clientIp: '198.51.100.1', tls: true }).allow).toBe(false);
    expect(decide(rules, { database: 'locked', clientIp: null, tls: true }).allow).toBe(false);
    expect(decide(rules, { database: 'locked', clientIp: '203.0.113.9', tls: false }).allow).toBe(false);
    expect(decide(rules, { database: 'tlsonly', clientIp: null, tls: true })).toEqual({ allow: true });
    expect(decide(rules, { database: 'tlsonly', clientIp: '1.1.1.1', tls: false }).allow).toBe(false);
    expect(decide(rules, { database: 'open', clientIp: null, tls: false })).toEqual({ allow: true });
    expect(decide({ ...rules, tlsRequiredEverywhere: true }, { database: 'open', clientIp: null, tls: false }).allow).toBe(false);
  });
});

// End to end over real sockets, with a throwaway self-signed certificate. Skipped where openssl is missing.
let haveOpenssl = true;
try {
  execFileSync('openssl', ['version'], { stdio: 'ignore' });
} catch {
  haveOpenssl = false;
}
(haveOpenssl ? describe : describe.skip)('gate over sockets', () => {
  let cert: Buffer;
  let key: Buffer;
  let upstream: Server;
  let upstreamPort: number;
  const seen: Buffer[] = [];
  /** Sockets the stand-in pooler holds open, and a delay before it answers the SSLRequest. */
  const upstreamOpen = new Set<any>();
  let answerDelayMs = 0;

  beforeAll(async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pg-gate-'));
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=localhost', '-days', '1', '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem')], { stdio: 'ignore' });
    cert = readFileSync(join(dir, 'c.pem'));
    key = readFileSync(join(dir, 'k.pem'));
    const ctx = createSecureContext({ cert, key });
    // A stand-in pooler: answers S to SSLRequest, then records what arrives over TLS and answers "R".
    upstream = createTcpServer((sock) => {
      upstreamOpen.add(sock);
      sock.on('close', () => upstreamOpen.delete(sock));
      sock.on('error', () => undefined);
      sock.once('data', async (b) => {
        if (b.length === 8 && b.readUInt32BE(4) === 80877103) {
          if (answerDelayMs) await new Promise((r) => setTimeout(r, answerDelayMs));
          if (sock.destroyed) return;
          sock.write('S');
          const t = new TLSSocket(sock, { isServer: true, secureContext: ctx });
          t.on('error', () => undefined);
          t.on('data', (d) => {
            seen.push(d);
            t.write('R');
          });
        } else {
          seen.push(b);
          sock.end();
        }
      });
    });
    await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', () => r()));
    upstreamPort = (upstream.address() as any).port;
  });
  afterAll(() => upstream.close());

  function gate(rulesJson: any, proxyTrustedCidrs: string[] = ['127.0.0.1/32']) {
    const server = startGate({
      proxyTrustedCidrs,
      listenPort: 0,
      listenHost: '127.0.0.1',
      upstreamHost: '127.0.0.1',
      upstreamPort,
      cert,
      key,
      rules: () => rulesJson,
      requireProxyHeader: true,
    });
    return new Promise<{ server: Server; port: number }>((r) => server.on('listening', () => r({ server, port: (server.address() as any).port })));
  }

  /** Connect like libpq with sslmode=require behind a PROXY v2 balancer; resolve with the first bytes back. */
  function client(port: number, srcIp: number[], db: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const raw = netConnect({ host: '127.0.0.1', port }, () => {
        raw.write(Buffer.concat([v2({ addr: [...srcIp, 10, 0, 0, 1] }), Buffer.from([0, 0, 0, 8, 4, 210, 22, 47])]));
      });
      raw.once('data', (b) => {
        if (b.toString() !== 'S') return reject(new Error('no S'));
        const t = tlsConnect({ socket: raw, rejectUnauthorized: false }, () => t.write(startup({ user: 'u', database: db })));
        t.once('data', (d) => {
          resolve(d[0] === 0x45 ? `error:${d.toString('utf8')}` : d.toString());
          t.destroy();
        });
        t.on('error', reject);
      });
      raw.on('error', reject);
      raw.on('close', () => reject(new Error('closed by the gate')));
    });
  }

  const RULES = { version: 1, generatedAt: '', tlsRequiredEverywhere: true, databases: { locked: { allowedCidrs: ['203.0.113.0/24'], tlsRequired: true } } };

  it('lets an allowed address through and replays the startup to the pooler', async () => {
    const { server, port } = await gate(RULES);
    seen.length = 0;
    await expect(client(port, [203, 0, 113, 5], 'locked')).resolves.toBe('R');
    expect(parseStartupPacket(seen[0])).toMatchObject({ ok: true, packet: { database: 'locked', user: 'u' } });
    server.close();
  });

  it('refuses another address with a PostgreSQL error', async () => {
    const { server, port } = await gate(RULES);
    const r = await client(port, [198, 51, 100, 1], 'locked');
    expect(r).toContain('error:');
    expect(r).toContain('198.51.100.1');
    server.close();
  });

  it('never believes a PROXY header when no trusted peers are configured', async () => {
    const { server, port } = await gate(RULES, []);
    await expect(client(port, [203, 0, 113, 5], 'locked')).rejects.toThrow();
    server.close();
  });

  it('closes the pooler connection when the client resets before it is wired (no leak)', async () => {
    const { server, port } = await gate(RULES);
    answerDelayMs = 300;
    try {
      for (let i = 0; i < 5; i++) {
        await new Promise<void>((resolve, reject) => {
          const raw = netConnect({ host: '127.0.0.1', port }, () => {
            raw.write(Buffer.concat([v2({ addr: [203, 0, 113, 5, 10, 0, 0, 1] }), Buffer.from([0, 0, 0, 8, 4, 210, 22, 47])]));
          });
          raw.on('error', () => undefined);
          raw.once('data', () => {
            const t = tlsConnect({ socket: raw, rejectUnauthorized: false }, () => {
              t.write(startup({ user: 'u', database: 'locked' }));
              // The startup is on its way; reset before the gate has the pooler connected.
              setTimeout(() => {
                raw.resetAndDestroy();
                resolve();
              }, 50);
            });
            t.on('error', () => undefined);
          });
          setTimeout(() => reject(new Error('no answer')), 2000);
        });
      }
      await new Promise((r) => setTimeout(r, 1000));
      expect(upstreamOpen.size).toBe(0);
    } finally {
      answerDelayMs = 0;
      server.close();
    }
  });

  it('refuses everything while no rules are loaded', async () => {
    const { server, port } = await gate(null);
    expect(await client(port, [203, 0, 113, 5], 'open')).toContain('starting');
    server.close();
  });
});
