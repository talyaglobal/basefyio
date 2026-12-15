import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import { blockList, createEgressProxy, DEFAULT_DENY_CIDRS } from '../src/egress.ts';
import { mintEgressToken, sha256Hex, verifyRequest } from '../src/fn-wire.ts';
import { createEgressReporter } from '../src/egress-report.ts';

const KEY = 'e'.repeat(32);
let proxy: http.Server;
let proxyPort: number;
let upstream: http.Server;
let upPort: number;
const logs: Record<string, unknown>[] = [];
let rebindCalls = 0;

const auth = (grant: Parameters<typeof mintEgressToken>[1]) => 'Basic ' + Buffer.from(`${grant.p}:${mintEgressToken(KEY, { x: Math.floor(Date.now() / 1000) + 3600, ...grant })}`).toString('base64');
const ANY = auth({ p: 'proj', h: ['*'] });

before(async () => {
  upstream = http.createServer((req, res) => {
    if (req.url === '/sse') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      let n = 0;
      const t = setInterval(() => {
        res.write(`data: ${n++}\n\n`);
        if (n === 3) {
          clearInterval(t);
          res.end();
        }
      }, 50);
      return;
    }
    res.writeHead(200, { 'content-type': 'text/plain', 'x-seen-host': String(req.headers.host), 'x-seen-proxy-auth': String(req.headers['proxy-authorization'] ?? '') });
    res.end(`upstream ${req.method} ${req.url}`);
  });
  upstream.on('upgrade', (_req, socket) => {
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
    socket.on('data', (d) => socket.write(d));
  });
  await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', r));
  upPort = (upstream.address() as AddressInfo).port;
  proxy = createEgressProxy({
    key: KEY,
    log: (l) => logs.push(l),
    testPublicAddresses: ['127.0.0.1'],
    allowedPorts: [80, 443, upPort],
    resolve: async (host) => {
      if (host === 'up.example.com') return ['127.0.0.1'];
      if (host === 'private.example.com') return ['10.0.0.5'];
      if (host === 'mixed.example.com') return ['127.0.0.1', '192.168.1.1'];
      if (host === 'metadata.example.com') return ['169.254.169.254'];
      if (host === 'rebind.example.com') return ++rebindCalls === 1 ? ['127.0.0.1'] : ['10.0.0.1'];
      throw new Error('NXDOMAIN');
    },
  });
  await new Promise<void>((r) => proxy.listen(0, '127.0.0.1', r));
  proxyPort = (proxy.address() as AddressInfo).port;
});

after(() => {
  proxy.close();
  upstream.close();
});

function connect(target: string, authHeader?: string): Promise<{ status: number; socket: net.Socket; head: string }> {
  return new Promise((resolve, reject) => {
    const s = net.connect(proxyPort, '127.0.0.1');
    s.on('error', reject);
    s.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n${authHeader ? `Proxy-Authorization: ${authHeader}\r\n` : ''}\r\n`);
    let buf = '';
    s.on('data', function onData(d) {
      buf += d.toString('latin1');
      const end = buf.indexOf('\r\n\r\n');
      if (end === -1) return;
      s.off('data', onData);
      resolve({ status: Number(buf.split(' ')[1]), socket: s, head: buf.slice(0, end) });
    });
  });
}

function viaProxy(url: string, authHeader?: string, method = 'GET'): Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: proxyPort, method, path: url, headers: authHeader ? { 'proxy-authorization': authHeader } : {} }, (res) => {
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body, headers: res.headers }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('plain http through the proxy reaches a public host; the proxy credential is not forwarded', async () => {
  const r = await viaProxy(`http://up.example.com:${upPort}/hello?x=1`, ANY);
  assert.equal(r.status, 200);
  assert.equal(r.body, 'upstream GET /hello?x=1');
  assert.equal(r.headers['x-seen-host'], `up.example.com:${upPort}`);
  assert.equal(r.headers['x-seen-proxy-auth'], '');
});

test('CONNECT tunnels to the checked address', async () => {
  const { status, socket } = await connect(`up.example.com:${upPort}`, ANY);
  assert.equal(status, 200);
  const reply = await new Promise<string>((resolve) => {
    let b = '';
    socket.on('data', (d) => {
      b += d;
      if (b.includes('upstream')) resolve(b);
    });
    socket.write(`GET /tunnel HTTP/1.1\r\nHost: up.example.com\r\nConnection: close\r\n\r\n`);
  });
  assert.match(reply, /upstream GET \/tunnel/);
  socket.destroy();
});

test('server-sent events pass through unbuffered', async () => {
  const chunks: number[] = [];
  await new Promise<void>((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: proxyPort, path: `http://up.example.com:${upPort}/sse`, headers: { 'proxy-authorization': ANY } }, (res) => {
      res.on('data', () => chunks.push(Date.now()));
      res.on('end', resolve);
    });
    req.on('error', reject);
    req.end();
  });
  assert.ok(chunks.length >= 3, `got ${chunks.length} chunks`);
});

test('ws:// upgrade is passed through', async () => {
  const s = net.connect(proxyPort, '127.0.0.1');
  s.write(`GET http://up.example.com:${upPort}/ws HTTP/1.1\r\nHost: up.example.com\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nProxy-Authorization: ${ANY}\r\n\r\n`);
  const got = await new Promise<string>((resolve) => {
    let b = '';
    s.on('data', (d) => {
      b += d;
      if (b.includes('\r\n\r\n')) {
        if (!b.includes('echo-me')) s.write('echo-me');
        else resolve(b);
      }
    });
  });
  assert.match(got, /101 Switching Protocols/);
  assert.match(got, /echo-me/);
  s.destroy();
});

test('no token, a forged token, a token of another key: 407', async () => {
  assert.equal((await viaProxy(`http://up.example.com:${upPort}/`)).status, 407);
  assert.equal((await viaProxy(`http://up.example.com:${upPort}/`, 'Basic ' + Buffer.from('proj:abc.def').toString('base64'))).status, 407);
  const other = 'Basic ' + Buffer.from(`proj:${mintEgressToken('z'.repeat(32), { p: 'proj', h: ['*'], x: Math.floor(Date.now() / 1000) + 3600 })}`).toString('base64');
  assert.equal((await connect(`up.example.com:${upPort}`, other)).status, 407);
});

test('ports other than 80 / 443 are refused', async () => {
  for (const port of [22, 5432, 6379, 8080, 3128]) {
    const { status, socket } = await connect(`up.example.com:${port}`, ANY);
    assert.equal(status, 403, `port ${port}`);
    socket.destroy();
  }
});

test('private, loopback, link-local and metadata addresses are refused in every spelling', async () => {
  for (const target of [
    '10.0.0.5:443',
    '172.16.0.1:443',
    '192.168.0.1:443',
    '169.254.169.254:80',
    '100.64.0.1:443',
    '0.0.0.0:443',
    '[::1]:443',
    '[::ffff:127.0.0.1]:443',
    '[::ffff:7f00:1]:443',
    '[::ffff:a9fe:a9fe]:80',
    '[fd00::1]:443',
    '[fe80::1]:443',
    '[64:ff9b::a00:1]:443',
    // Security review 2026-12-15 (F3): long forms of loopback and metadata.
    '[0:0:0:0:0:ffff:7f00:1]:443',
    '[0:0:0:0:0:ffff:a9fe:a9fe]:80',
    '[::0:ffff:7f00:1]:443',
    '[0::1]:443',
    '[0:0:0:0:0:0:0:1]:443',
    '[0:0:0:0:0:0:a9fe:a9fe]:80',
    '[::]:443',
    '[2002:7f00:1::]:443',
    '[fd00:ec2::254]:80',
    '2130706433:443',
    '0x7f000001:443',
    '017700000001:443',
    'private.example.com:443',
    'mixed.example.com:443',
    'metadata.example.com:80',
    'postgres:443',
    'localhost:443',
    'kubernetes.default.svc.cluster.local:443',
  ]) {
    const { status, socket } = await connect(target, ANY);
    assert.ok(status === 403 || status === 502, `${target} answered ${status}`);
    socket.destroy();
  }
  // In plain-http form too.
  assert.equal((await viaProxy('http://169.254.169.254/latest/meta-data/', ANY)).status, 403);
  assert.equal((await viaProxy('http://10.0.0.5/', ANY)).status, 403);
});

test('DNS rebinding: the address checked is the address connected to', async () => {
  rebindCalls = 0;
  const r = await viaProxy(`http://rebind.example.com:${upPort}/x`, ANY);
  // The first answer (public in this fixture) was checked and used; the name was not resolved again.
  assert.equal(r.status, 200);
  assert.equal(rebindCalls, 1);
});

test('the allow-list of the token is enforced; build tokens reach the registries only', async () => {
  const stripeOnly = auth({ p: 'proj', h: ['api.stripe.com'] });
  assert.equal((await viaProxy(`http://up.example.com:${upPort}/`, stripeOnly)).status, 403);
  const build = auth({ p: 'proj', h: [], b: true });
  assert.equal((await connect(`up.example.com:${upPort}`, build)).status, 403);
  const { status } = await connect('registry.npmjs.org:443', auth({ p: 'proj', h: [], b: true }));
  assert.equal(status, 502); // allowed by name; this fixture's resolver does not know it
});

test('LOW-1: a build token cannot reach a bare public address', async () => {
  const build = auth({ p: 'proj', h: [], b: true });
  // 127.0.0.1 counts as public in this fixture: before the fix a build grant reached any public address literal.
  assert.equal((await connect(`127.0.0.1:${upPort}`, build)).status, 403);
  assert.equal((await viaProxy(`http://127.0.0.1:${upPort}/`, build)).status, 403);
  // An ordinary grant that allows every host still reaches it.
  assert.equal((await connect(`127.0.0.1:${upPort}`, auth({ p: 'proj', h: ['*'] }))).status, 200);
});

test('the log names the host and the decision, never the path or the token', () => {
  const text = JSON.stringify(logs);
  assert.ok(logs.some((l) => l.decision === 'allow' && l.project === 'proj'));
  assert.ok(!text.includes('/hello'));
  assert.ok(!text.includes(mintEgressToken(KEY, { p: 'proj', h: ['*'] })));
});

test('Stage 19: a refusal with a valid token names the project in the log; a refusal without one does not', () => {
  assert.ok(logs.some((l) => l.decision === 'deny' && l.project === 'proj' && l.port === 22));
  assert.ok(logs.some((l) => l.decision === 'deny' && l.project === null));
});

test('Stage 19: the egress reporter counts per project, host, port and decision and sends a signed report', async () => {
  const seen: Array<{ url: string; init: any }> = [];
  const reporter = createEgressReporter({
    url: 'http://api.test/api/internal/functions/egress',
    key: KEY,
    intervalMs: 3_600_000,
    maxKeys: 3,
    fetchImpl: (async (url: string, init: any) => (seen.push({ url, init }), new Response(null, { status: 202 }))) as any,
  });
  for (let i = 0; i < 4; i++) reporter.note({ project: 'proj', host: 'API.Example.com', port: 443, decision: 'allow', path: '/secret' });
  reporter.note({ project: null, host: 'x.example', port: 443, decision: 'deny' });
  reporter.note({ project: 'proj', host: 'y.example', port: 80, decision: 'deny' });
  reporter.note({ project: 'proj', host: 'z.example', port: 80, decision: 'deny' }); // past maxKeys: dropped
  reporter.note({ host: '', port: 443, decision: 'allow' }); // ignored
  const r = await reporter.flush();
  reporter.stop();
  assert.deepEqual(r, { sent: 3, ok: true });
  const body = seen[0].init.body as Buffer;
  const parsed = JSON.parse(body.toString());
  assert.deepEqual(parsed.entries[0], { project: 'proj', host: 'api.example.com', port: 443, decision: 'allow', count: 4 });
  assert.ok(!body.toString().includes('/secret'));
  const v = verifyRequest(KEY, 'POST', '/api/internal/functions/egress', seen[0].init.headers);
  assert.ok(v.ok && v.bodyHash === sha256Hex(body));
  assert.deepEqual(await reporter.flush(), { sent: 0, ok: true });
});

test('per-project connection cap', async () => {
  const capped = createEgressProxy({ key: KEY, maxConnectionsPerProject: 1, testPublicAddresses: ['127.0.0.1'], allowedPorts: [upPort], log: () => undefined, resolve: async () => ['127.0.0.1'] });
  await new Promise<void>((r) => capped.listen(0, '127.0.0.1', r));
  const port = (capped.address() as AddressInfo).port;
  const open = (p: string) =>
    new Promise<number>((resolve) => {
      const s = net.connect(port, '127.0.0.1');
      s.write(`CONNECT up.example.com:${upPort} HTTP/1.1\r\nProxy-Authorization: ${auth({ p, h: ['*'] })}\r\n\r\n`);
      s.once('data', (d) => resolve(Number(d.toString().split(' ')[1])));
    });
  assert.equal(await open('a'), 200);
  assert.equal(await open('a'), 429);
  assert.equal(await open('b'), 200);
  capped.closeAllConnections?.();
  capped.close();
});

test("M2: the cluster's own public addresses (FN_EGRESS_DENY_CIDRS) are refused like private ones", async () => {
  const seen: Record<string, unknown>[] = [];
  const p = createEgressProxy({
    key: KEY,
    log: (l) => seen.push(l),
    denyCidrs: ['5.9.10.0/24', '2a01:4f8:1:2::/64'],
    resolve: async (host) => {
      if (host === 'node.example.com') return ['5.9.10.11'];
      if (host === 'node6.example.com') return ['2a01:4f8:1:2::5'];
      if (host === 'mapped.example.com') return ['::ffff:5.9.10.12'];
      throw new Error('NXDOMAIN');
    },
  });
  await new Promise<void>((r) => p.listen(0, '127.0.0.1', r));
  const port = (p.address() as AddressInfo).port;
  for (const host of ['node.example.com', 'node6.example.com', 'mapped.example.com']) {
    const status = await new Promise<number>((resolve, reject) => {
      const s = net.connect(port, '127.0.0.1');
      s.on('error', reject);
      s.write(`CONNECT ${host}:443 HTTP/1.1\r\nHost: ${host}:443\r\nProxy-Authorization: ${ANY}\r\n\r\n`);
      s.once('data', (d) => {
        resolve(Number(d.toString('latin1').split(' ')[1]));
        s.destroy();
      });
    });
    assert.equal(status, 403, host);
  }
  p.close();
});

test('M2: the deny list parses IPv4 and IPv6 ranges and refuses a malformed entry', () => {
  const list = blockList([...DEFAULT_DENY_CIDRS, '5.9.10.0/24']);
  assert.equal(list.check('5.9.10.200', 'ipv4'), true);
  assert.equal(list.check('5.9.11.1', 'ipv4'), false);
  assert.equal(list.check('100.64.3.4', 'ipv4'), true);
  assert.equal(list.check('fd12::1', 'ipv6'), true);
  assert.throws(() => blockList(['5.9.10.0/33']));
  assert.throws(() => blockList(['not-an-ip/24']));
});
