// Stage 17 (network reach): exact host:port grants and the project database route through the egress proxy.
// Security regression set (roadmap 6.5): grant-list bypass, port set, mail ports, private addresses through CONNECT,
// IPv6 and odd spellings, DNS rebinding, connection and byte caps, cross-project database reach, no secret in a log.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import tls from 'node:tls';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createEgressProxy, DB_ALIAS, parseStartup, pgError, serializeStartup, startupProblem } from '../src/egress.ts';
import { canonicalHostPort, hostAllowed, hostPortAllowed, mintEgressToken, verifyEgressToken, type EgressGrant } from '../src/fn-wire.ts';

const KEY = 'k'.repeat(32);
const auth = (grant: Omit<EgressGrant, 'x'> & { x?: number }) =>
  'Basic ' + Buffer.from(`${grant.p}:${mintEgressToken(KEY, { x: Math.floor(Date.now() / 1000) + 3600, ...grant })}`).toString('base64');

let echo: net.Server;
let echoPort: number;
let pooler: net.Server;
let poolerPort: number;
let plainPooler: net.Server;
let plainPoolerPort: number;
const poolerSeen: Array<{ params: Array<[string, string]>; tls: boolean; cancel?: boolean }> = [];
let tlsKey: Buffer;
let tlsCert: Buffer;
let rebind = 0;
const logs: Record<string, unknown>[] = [];
const proxies: http.Server[] = [];

const hasOpenssl = spawnSync('openssl', ['version'], { stdio: 'ignore' }).status === 0;

function makeProxy(extra: Partial<Parameters<typeof createEgressProxy>[0]> = {}): Promise<number> {
  const p = createEgressProxy({
    key: KEY,
    log: (l) => logs.push(l),
    testPublicAddresses: ['127.0.0.1'],
    tcpPorts: [echoPort, 5432, 6379],
    resolve: async (host) => {
      if (host === 'db.example.com' || host === 'up.example.com') return ['127.0.0.1'];
      if (host === 'private.example.com') return ['10.1.2.3'];
      if (host === 'rebind.example.com') return ++rebind === 1 ? ['127.0.0.1'] : ['169.254.169.254'];
      throw new Error('NXDOMAIN');
    },
    db: { host: '127.0.0.1', port: poolerPort, ca: tlsCert, servername: 'localhost', maxConnectionsPerProject: 2 },
    ...extra,
  });
  proxies.push(p);
  return new Promise((r) => p.listen(0, '127.0.0.1', () => r((p.address() as AddressInfo).port)));
}

let proxyPort: number;

before(async () => {
  if (hasOpenssl) {
    // A throwaway certificate made at run time (no key material in the repository).
    const dir = mkdtempSync(path.join(tmpdir(), 'fn-s17-'));
    spawnSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '1', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost', '-keyout', `${dir}/k.pem`, '-out', `${dir}/c.pem`], { stdio: 'ignore' });
    tlsKey = readFileSync(`${dir}/k.pem`);
    tlsCert = readFileSync(`${dir}/c.pem`);
    rmSync(dir, { recursive: true, force: true });
  }
  echo = net.createServer((s) => s.on('data', (d) => s.write(d)).on('error', () => undefined));
  await new Promise<void>((r) => echo.listen(0, '127.0.0.1', r));
  echoPort = (echo.address() as AddressInfo).port;

  // A pooler stand-in: answers the SSL request with S, then speaks TLS; records the startup it gets and answers
  // AuthenticationOk + ReadyForQuery, then echoes.
  pooler = net.createServer((raw) => {
    raw.on('error', () => undefined);
    raw.once('data', (b) => {
      if (b.length !== 8 || b.readInt32BE(4) !== 80877103) return raw.destroy();
      raw.write('S');
      const s = new tls.TLSSocket(raw, { isServer: true, key: tlsKey, cert: tlsCert });
      s.on('error', () => undefined);
      let buf = Buffer.alloc(0);
      let started = false;
      s.on('data', (d) => {
        if (started) return s.write(d);
        buf = Buffer.concat([buf, d]);
        if (buf.length < 8 || buf.length < buf.readInt32BE(0)) return;
        const msg = buf.subarray(0, buf.readInt32BE(0));
        if (msg.readInt32BE(4) === 80877102) {
          poolerSeen.push({ params: [], tls: true, cancel: true });
          return s.end();
        }
        poolerSeen.push({ params: parseStartup(Buffer.from(msg))!.params, tls: true });
        started = true;
        s.write(Buffer.from([0x52, 0, 0, 0, 8, 0, 0, 0, 0, 0x5a, 0, 0, 0, 5, 0x49]));
        const rest = buf.subarray(msg.length);
        if (rest.length) s.write(rest);
      });
    });
  });
  await new Promise<void>((r) => pooler.listen(0, '127.0.0.1', r));
  poolerPort = (pooler.address() as AddressInfo).port;
  // A pooler without TLS: answers N.
  plainPooler = net.createServer((raw) => raw.once('data', () => raw.write('N')).on('error', () => undefined));
  await new Promise<void>((r) => plainPooler.listen(0, '127.0.0.1', r));
  plainPoolerPort = (plainPooler.address() as AddressInfo).port;
  proxyPort = await makeProxy();
});

after(() => {
  for (const p of proxies) p.close();
  echo.close();
  pooler.close();
  plainPooler.close();
});

function connectVia(port: number, target: string, authHeader?: string): Promise<{ status: number; socket: net.Socket; body: string }> {
  return new Promise((resolve, reject) => {
    const s = net.connect(port, '127.0.0.1');
    s.on('error', reject);
    s.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n${authHeader ? `Proxy-Authorization: ${authHeader}\r\n` : ''}\r\n`);
    let buf = Buffer.alloc(0);
    s.on('data', function onData(d: Buffer) {
      buf = Buffer.concat([buf, d]);
      const end = buf.indexOf('\r\n\r\n');
      if (end === -1) return;
      s.off('data', onData);
      const head = buf.subarray(0, end).toString('latin1');
      const status = Number(head.split(' ')[1]);
      const rest = buf.subarray(end + 4);
      if (status !== 200) {
        const len = Number(/content-length: (\d+)/i.exec(head)?.[1] ?? 0);
        const done = () => resolve({ status, socket: s, body: buf.subarray(end + 4, end + 4 + len).toString() });
        if (rest.length >= len) return done();
        s.on('data', (more: Buffer) => {
          buf = Buffer.concat([buf, more]);
          if (buf.length >= end + 4 + len) done();
        });
        return;
      }
      if (rest.length) s.unshift(rest);
      resolve({ status, socket: s, body: '' });
    });
  });
}
const connect = (target: string, a?: string) => connectVia(proxyPort, target, a);

function roundTrip(s: net.Socket, data: Buffer | string): Promise<Buffer> {
  return new Promise((resolve) => {
    const want = Buffer.byteLength(data as string);
    let got = Buffer.alloc(0);
    const on = (d: Buffer) => {
      got = Buffer.concat([got, d]);
      if (got.length >= want) {
        s.off('data', on);
        resolve(got);
      }
    };
    s.on('data', on);
    s.write(data);
  });
}

/** A startup message as a driver writes it (every key, unlike serializeStartup, which drops empty options). */
function startup(params: Record<string, string>, version = 196608): Buffer {
  const body = Buffer.concat([...Object.entries(params).map(([k, v]) => Buffer.from(`${k}\0${v}\0`)), Buffer.from([0])]);
  const out = Buffer.alloc(8 + body.length);
  out.writeInt32BE(out.length, 0);
  out.writeInt32BE(version, 4);
  body.copy(out, 8);
  return out;
}

/** Sends a startup through a database tunnel; resolves with the first answer bytes. */
async function dbStartup(a: string, params: Record<string, string>, opts: { sslFirst?: boolean; port?: number; proxy?: number } = {}): Promise<{ status: number; answer: Buffer; socket: net.Socket }> {
  const t = await connectVia(opts.proxy ?? proxyPort, `${DB_ALIAS}:${opts.port ?? 6432}`, a);
  if (t.status !== 200) return { status: t.status, answer: Buffer.from(t.body), socket: t.socket };
  if (opts.sslFirst) {
    const b = Buffer.alloc(8);
    b.writeInt32BE(8, 0);
    b.writeInt32BE(80877103, 4);
    const n = await new Promise<Buffer>((resolve) => {
      t.socket.once('data', resolve);
      t.socket.write(b);
    });
    assert.equal(n.toString(), 'N', 'an SSL request on the hop to the proxy gets N');
  }
  const answer = await new Promise<Buffer>((resolve) => {
    let got = Buffer.alloc(0);
    t.socket.on('data', (d: Buffer) => {
      got = Buffer.concat([got, d]);
      if (got.length >= 5 && got.length >= 1 + got.readInt32BE(1)) resolve(got);
    });
    t.socket.on('close', () => resolve(got));
    t.socket.write(startup(params));
  });
  return { status: 200, answer, socket: t.socket };
}

const errorText = (b: Buffer) => (b[0] === 0x45 ? /M([^\0]*)\0/.exec(b.subarray(5).toString())?.[1] ?? '' : '');

// ── grants ──

test('S17 grants: exact host:port only; canonical forms; no wildcard reaches another port', () => {
  assert.equal(canonicalHostPort('DB.Example.com.:5432')?.key, 'db.example.com:5432');
  assert.equal(canonicalHostPort('[2001:DB8:0::1]:5432')?.key, '[2001:db8::1]:5432');
  for (const bad of ['*:5432', '*.example.com:5432', '127.1:5432', '0x7f.1:5432', 'db.example.com:05432', 'db.example.com:70000', 'single:5432', 'db.example.com:', '[nope]:5432']) {
    assert.equal(canonicalHostPort(bad), null, bad);
  }
  assert.ok(hostPortAllowed('DB.example.com', 5432, ['db.example.com:5432']));
  assert.ok(!hostPortAllowed('db.example.com', 5433, ['db.example.com:5432']));
  assert.ok(!hostPortAllowed('db.example.com', 5432, ['*', '*.example.com', 'db.example.com']));
  assert.ok(!hostPortAllowed('x.db.example.com', 5432, ['db.example.com:5432']));
  assert.ok(hostPortAllowed('2001:db8::1', 5432, ['[2001:db8:0:0::1]:5432']));
  // A host:port grant never opens the host on 80 / 443 and never counts as a host pattern.
  assert.ok(!hostAllowed('db.example.com', ['db.example.com:5432']));
});

test('S17 tokens: a database grant must name plain identifiers', () => {
  const ok = mintEgressToken(KEY, { p: 'p', h: [], x: Math.floor(Date.now() / 1000) + 60, d: { n: 'db_1', u: 'kb_fn_ab12' } });
  assert.deepEqual(verifyEgressToken(KEY, ok)?.d, { n: 'db_1', u: 'kb_fn_ab12' });
  const bad = mintEgressToken(KEY, { p: 'p', h: [], x: Math.floor(Date.now() / 1000) + 60, d: { n: 'db"; drop', u: 'x' } });
  assert.equal(verifyEgressToken(KEY, bad), null);
});

test('S17 tcp: a granted host:port is tunnelled; the same host on another port, by wildcard or by pattern is not', async () => {
  const a = auth({ p: 'proj', h: [`up.example.com:${echoPort}`] });
  const t = await connect(`up.example.com:${echoPort}`, a);
  assert.equal(t.status, 200);
  assert.equal((await roundTrip(t.socket, 'ping')).toString(), 'ping');
  t.socket.destroy();
  for (const [target, grant] of [
    ['up.example.com:5432', [`up.example.com:${echoPort}`]],
    [`up.example.com:${echoPort}`, ['*']],
    [`up.example.com:${echoPort}`, ['*.example.com']],
    [`up.example.com:${echoPort}`, ['up.example.com']],
    [`other.example.com:${echoPort}`, [`up.example.com:${echoPort}`]],
  ] as Array<[string, string[]]>) {
    const r = await connect(target, auth({ p: 'proj', h: grant }));
    assert.equal(r.status, 403, `${target} with ${grant}`);
    r.socket.destroy();
  }
});

test('S17 ports: only the safe set; mail ports never, not by grant and not by setting', async () => {
  for (const port of [25, 465, 587, 2525]) {
    const r = await connect(`up.example.com:${port}`, auth({ p: 'proj', h: [`up.example.com:${port}`, '*'] }));
    assert.equal(r.status, 403, `port ${port}`);
    assert.match(r.body, /mail port/);
    r.socket.destroy();
  }
  for (const port of [22, 3389, 11211, 9200]) {
    const r = await connect(`up.example.com:${port}`, auth({ p: 'proj', h: [`up.example.com:${port}`] }));
    assert.equal(r.status, 403, `port ${port}`);
    r.socket.destroy();
  }
  assert.throws(() => createEgressProxy({ key: KEY, tcpPorts: [5432, 25] }), /mail port/);
  assert.throws(() => createEgressProxy({ key: KEY, allowedPorts: [80, 443, 587] }), /mail port/);
});

test('S17 tcp: CONNECT only; plain http and Upgrade requests never reach a granted TCP port', async () => {
  const a = auth({ p: 'proj', h: [`up.example.com:${echoPort}`] });
  const status = await new Promise<number>((resolve) => {
    const req = http.request({ host: '127.0.0.1', port: proxyPort, path: `http://up.example.com:${echoPort}/`, headers: { 'proxy-authorization': a } }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on('error', () => resolve(0));
    req.end();
  });
  assert.equal(status, 403);
});

test('S17 tcp: a build token reaches no TCP port', async () => {
  const r = await connect(`up.example.com:${echoPort}`, auth({ p: 'proj', h: [`up.example.com:${echoPort}`], b: true }));
  assert.equal(r.status, 403);
  r.socket.destroy();
});

test('S17 tcp: private, metadata, loopback and odd spellings stay refused even when granted', async () => {
  for (const target of [
    '10.0.0.5:5432',
    '169.254.169.254:5432',
    '127.0.0.2:5432',
    '[::1]:5432',
    '[::ffff:7f00:1]:5432',
    '[::ffff:a9fe:a9fe]:5432',
    '[0:0:0:0:0:ffff:7f00:1]:5432',
    '[fd00:ec2::254]:5432',
    '[64:ff9b::a00:1]:5432',
    '[2002:a9fe:a9fe::]:5432',
    '2130706433:5432',
    '0x7f000001:5432',
    '127.1:5432',
    'private.example.com:5432',
    'localhost:5432',
    'kubernetes.default.svc.cluster.local:6379',
    `${DB_ALIAS.replace('db', 'platform')}:5432`,
  ]) {
    const r = await connect(target, auth({ p: 'proj', h: [target, '*'] }));
    assert.ok(r.status === 403 || r.status === 502, `${target} answered ${r.status}`);
    r.socket.destroy();
  }
});

test('S17 tcp: DNS rebinding: every connection resolves once and connects to the address it checked', async () => {
  rebind = 0;
  const a = auth({ p: 'proj', h: [`rebind.example.com:${echoPort}`] });
  const first = await connect(`rebind.example.com:${echoPort}`, a);
  assert.equal(first.status, 200);
  first.socket.destroy();
  const second = await connect(`rebind.example.com:${echoPort}`, a);
  assert.equal(second.status, 403);
  assert.match(second.body, /non-public/);
  second.socket.destroy();
});

test('S17 caps: TCP connections per project, separate from other projects', async () => {
  const port = await makeProxy({ maxTcpConnectionsPerProject: 2 });
  const a = auth({ p: 'capped', h: [`up.example.com:${echoPort}`] });
  const open = [await connectVia(port, `up.example.com:${echoPort}`, a), await connectVia(port, `up.example.com:${echoPort}`, a)];
  assert.deepEqual(open.map((o) => o.status), [200, 200]);
  const third = await connectVia(port, `up.example.com:${echoPort}`, a);
  assert.equal(third.status, 429);
  third.socket.destroy();
  const other = await connectVia(port, `up.example.com:${echoPort}`, auth({ p: 'other', h: [`up.example.com:${echoPort}`] }));
  assert.equal(other.status, 200);
  // HTTPS on 443 is not counted against the TCP cap (its own, larger cap).
  other.socket.destroy();
  for (const o of open) o.socket.destroy();
});

test('S17 caps: a tunnel past its byte cap is cut; past the hourly cap no new tunnel opens; the close line has counts only', async () => {
  const port = await makeProxy({ tcpMaxBytesPerConnection: 1000, tcpBytesPerHour: 3000 });
  const a = auth({ p: 'bytes', h: [`up.example.com:${echoPort}`] });
  const t = await connectVia(port, `up.example.com:${echoPort}`, a);
  assert.equal(t.status, 200);
  const closed = new Promise<void>((r) => t.socket.on('close', () => r()));
  t.socket.on('data', () => undefined);
  t.socket.write(Buffer.alloc(800, 0x61));
  await new Promise((r) => setTimeout(r, 100));
  t.socket.write(Buffer.alloc(800, 0x62));
  await closed;
  const line = logs.find((l) => l.kind === 'tcp_close' && l.project === 'bytes' && l.cut);
  assert.ok(line, 'a close line with the cut');
  assert.equal(line!.cut, 'connection byte cap');
  assert.ok(!JSON.stringify(line).includes('aaaa'), 'no content in the log');
  // Two more tunnels use up the hour (each cut at its own cap), then the next one is refused.
  for (let i = 0; i < 2; i++) {
    const u = await connectVia(port, `up.example.com:${echoPort}`, a);
    if (u.status !== 200) break;
    const c = new Promise<void>((r) => u.socket.on('close', () => r()));
    u.socket.on('data', () => undefined);
    u.socket.write(Buffer.alloc(1200, 0x63));
    await c;
  }
  const refused = await connectVia(port, `up.example.com:${echoPort}`, a);
  assert.equal(refused.status, 429);
  assert.match(refused.body, /hour/);
  refused.socket.destroy();
});

// ── the database route ──

const DB = { n: 'proj_db_1', u: 'kb_fn_0123456789' };

test('S17 db: off unless the token carries the database grant; never for a build; ports 6432 and 5432 only', async () => {
  const none = await connect(`${DB_ALIAS}:6432`, auth({ p: 'proj', h: ['*'] }));
  assert.equal(none.status, 403);
  assert.match(none.body, /off for this project/);
  none.socket.destroy();
  const build = await connect(`${DB_ALIAS}:6432`, auth({ p: 'proj', h: [], b: true, d: DB }));
  assert.equal(build.status, 403);
  build.socket.destroy();
  const port = await connect(`${DB_ALIAS}:6543`, auth({ p: 'proj', h: [], d: DB }));
  assert.equal(port.status, 403);
  port.socket.destroy();
  const noRoute = await makeProxy({ db: undefined });
  const r = await connectVia(noRoute, `${DB_ALIAS}:6432`, auth({ p: 'proj', h: [], d: DB }));
  assert.equal(r.status, 403);
  r.socket.destroy();
  // Plain http to the alias is refused (CONNECT only).
  const status = await new Promise<number>((resolve) => {
    const req = http.request({ host: '127.0.0.1', port: proxyPort, path: `http://${DB_ALIAS}:6432/`, headers: { 'proxy-authorization': auth({ p: 'proj', h: ['*'], d: DB }) } }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on('error', () => resolve(0));
    req.end();
  });
  assert.equal(status, 403);
});

test('S17 db: the grant role and database reach the pooler over TLS; an SSL request on the first hop gets N', { skip: !hasOpenssl }, async () => {
  poolerSeen.length = 0;
  const a = auth({ p: 'proj', h: [], d: DB });
  for (const sslFirst of [false, true]) {
    const r = await dbStartup(a, { user: DB.u, database: DB.n, application_name: 'test' }, { sslFirst });
    assert.equal(r.status, 200);
    assert.equal(r.answer[0], 0x52, 'AuthenticationOk relayed from the pooler');
    r.socket.destroy();
  }
  assert.equal(poolerSeen.length, 2);
  for (const s of poolerSeen) {
    assert.equal(s.tls, true);
    assert.deepEqual(s.params, [['user', DB.u], ['database', DB.n], ['application_name', 'test']]);
  }
});

test('S17 db: cross-project reach and session tricks are refused before the pooler is contacted', { skip: !hasOpenssl }, async () => {
  poolerSeen.length = 0;
  const a = auth({ p: 'proj', h: [], d: DB });
  for (const [params, why] of [
    [{ user: 'kb_fn_other00000', database: DB.n }, /user of BASEFYIO_DB_URL/],
    [{ user: DB.u, database: 'other_project_db' }, /own database/],
    [{ user: DB.u }, /own database/],
    [{ user: 'postgres', database: DB.n }, /user/],
    [{ user: DB.u, database: DB.n, options: '-c role=service_role' }, /options/],
    [{ user: DB.u, database: DB.n, replication: 'database' }, /replication/],
    [{ user: DB.u, database: DB.n, role: 'service_role' }, /role/],
    [{ user: DB.u, database: DB.n, _pq_: 'x' }, /not allowed/],
  ] as Array<[Record<string, string>, RegExp]>) {
    const r = await dbStartup(a, params);
    assert.equal(r.status, 200);
    assert.match(errorText(r.answer), why, JSON.stringify(params));
    r.socket.destroy();
  }
  // A duplicated user (the second could differ from what a reader of the first sees).
  const dup = serializeStartup({ version: 196608, params: [['user', DB.u], ['database', DB.n], ['user', 'postgres']] });
  assert.match(startupProblem(parseStartup(dup)!, DB) ?? '', /twice/);
  assert.equal(parseStartup(Buffer.from([0, 0, 0, 8, 0, 1, 0, 0])), null, 'protocol 1.0 refused');
  assert.equal(poolerSeen.length, 0, 'the pooler never saw a refused startup');
});

test('S17 db: a pooler without TLS is refused (TLS required)', { skip: !hasOpenssl }, async () => {
  const port = await makeProxy({ db: { host: '127.0.0.1', port: plainPoolerPort } });
  const r = await dbStartup(auth({ p: 'proj', h: [], d: DB }), { user: DB.u, database: DB.n }, { proxy: port });
  assert.match(errorText(r.answer), /did not accept TLS/);
  r.socket.destroy();
});

test('S17 db: a cancel request is passed on over TLS', { skip: !hasOpenssl }, async () => {
  poolerSeen.length = 0;
  const t = await connect(`${DB_ALIAS}:6432`, auth({ p: 'proj', h: [], d: DB }));
  const b = Buffer.alloc(16);
  b.writeInt32BE(16, 0);
  b.writeInt32BE(80877102, 4);
  b.writeInt32BE(42, 8);
  b.writeInt32BE(7, 12);
  t.socket.write(b);
  await new Promise<void>((r) => t.socket.on('close', () => r()));
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(poolerSeen.filter((s) => s.cancel).length, 1);
});

test('S17 db: database connections per project are capped', { skip: !hasOpenssl }, async () => {
  const a = auth({ p: 'dbcap', h: [], d: DB });
  const open = [await dbStartup(a, { user: DB.u, database: DB.n }), await dbStartup(a, { user: DB.u, database: DB.n })];
  const third = await connect(`${DB_ALIAS}:6432`, a);
  assert.equal(third.status, 429);
  third.socket.destroy();
  for (const o of open) o.socket.destroy();
});

test('S17 db: the password and the token never reach a log line', { skip: !hasOpenssl }, async () => {
  const secret = `pw-${Math.random().toString(36).slice(2)}-${Date.now()}`;
  const a = auth({ p: 'proj', h: [], d: DB });
  const r = await dbStartup(a, { user: DB.u, database: DB.n });
  // A cleartext password message after the startup, as a pooler with plain auth would ask for.
  const pw = Buffer.from(`p\0\0\0\0${secret}\0`);
  pw.writeInt32BE(pw.length - 1, 1);
  const echoed = await roundTrip(r.socket, pw);
  assert.ok(echoed.includes(Buffer.from(secret)), 'the bytes went through');
  r.socket.destroy();
  await new Promise((res) => setTimeout(res, 50));
  const all = JSON.stringify(logs);
  assert.ok(!all.includes(secret), 'no password in the log');
  assert.ok(!all.includes(a.slice(6)), 'no token in the log');
  assert.ok(logs.some((l) => l.kind === 'db_close' && typeof l.bytesUp === 'number'));
});

test('S17 db: the error answer is a well-formed Postgres ErrorResponse', () => {
  const e = pgError('no');
  assert.equal(e[0], 0x45);
  assert.equal(e.readInt32BE(1), e.length - 1);
  assert.equal(errorText(e), 'no');
});
