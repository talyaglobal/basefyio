import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync, readdirSync, readFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRedactor } from '../lib/redact.mjs';
import { main, shapeOf, diffShape, validateDefinition, EvidenceError } from '../record.mjs';

const ANON = 'bf_anon_' + 'Q'.repeat(10) + 'x9Zk3LmN0pRstUvWx1234567890abcdefg';
const SERVICE = 'bf_service_' + 'a1B2c3D4e5F6g7H8i9J0kLmNoPqRsTuVwXyZ';
const mk = () =>
  createRedactor({
    secrets: [{ value: ANON, label: 'anon-key' }, { value: SERVICE, label: 'service-key' }],
    urls: ['https://api.example-platform.test/api', 'https://api.example-platform.test'],
    hosts: ['api.example-platform.test'],
    ids: ['5b0e8c1a-1111-4222-8333-444455556666'],
  });

test('known secrets are replaced by their placeholder, also encoded', () => {
  const r = mk();
  const doc = { a: `key ${ANON}`, b: encodeURIComponent(ANON), c: Buffer.from(SERVICE).toString('base64'), [SERVICE]: 1 };
  const out = JSON.stringify(r.deep(doc));
  assert.ok(!out.includes(ANON) && !out.includes(SERVICE));
  assert.ok(out.includes('<anon-key>') && out.includes('<service-key>'));
  assert.deepEqual(r.findLeaks(out), []);
});

test('JWT-shaped strings, platform keys and connection strings', () => {
  const r = mk();
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NSJ9.c2lnbmF0dXJl';
  const out = r.deep({ t: jwt, k: 'bf_secret_ABCDEFGHIJKLMNOP', u: 'postgres://u:p@db:5432/x' });
  assert.equal(out.t, '<jwt>');
  assert.equal(out.k, '<api-key>');
  assert.equal(out.u, '<connection-string>');
});

test('e-mail addresses: example.com stays, everything else goes', () => {
  const r = mk();
  const out = r.deep({ a: 'maria@example.com', b: 'real.person@gmail.com', c: 'x@sub.example.com' });
  assert.equal(out.a, 'maria@example.com');
  assert.equal(out.b, 'redacted@example.com');
  assert.equal(out.c, 'redacted@example.com');
});

test('IP addresses are replaced, times and versions are not', () => {
  const r = mk();
  const out = r.deep({ a: 'from 203.0.113.7 and 10.0.0.12', b: '2001:0db8:0000:0000:0000:0000:0000:0001', c: '::1', d: '10:30:45', e: '5.5.2' });
  assert.equal(out.a, 'from <ip-address> and <ip-address>');
  assert.equal(out.b, '<ip-address>');
  assert.equal(out.c, '<ip-address>');
  assert.equal(out.d, '10:30:45');
  assert.equal(out.e, '5.5.2');
});

test('internal host names, the project URL, host and id', () => {
  const r = mk();
  const out = r.deep({
    a: 'redis.basefyio-app.svc.cluster.local:6379',
    b: 'kolaybase-platform-api-1',
    c: 'https://api.example-platform.test/api/rest/v1/books',
    d: 'api.example-platform.test',
    e: 'project 5b0e8c1a-1111-4222-8333-444455556666',
    f: 'localhost:3001',
  });
  assert.equal(out.a, '<internal-host>');
  assert.equal(out.b, '<internal-host>');
  assert.equal(out.c, '<project-url>/rest/v1/books');
  assert.equal(out.d, '<project-host>');
  assert.equal(out.e, 'project <project-id>');
  assert.equal(out.f, '<internal-host>');
});

test('findLeaks refuses a document where a run of a secret survived', () => {
  const r = mk();
  const leak = JSON.stringify({ hint: ANON.slice(0, 20) + '...' });
  assert.ok(r.findLeaks(leak).some((p) => p.startsWith('anon-key')));
  assert.deepEqual(r.findLeaks(JSON.stringify({ hint: 'bf_anon_<redacted>' })), []);
});

test('a secret shorter than 8 characters is a configuration error', () => {
  assert.throws(() => createRedactor({ secrets: [{ value: 'abc', label: 'x' }] }), /shorter than/);
});

test('shape compares status and key paths, not values', () => {
  const a = { response: { status: 200, body: { data: [{ id: 1, t: 'x' }], count: 3 } } };
  const b = { response: { status: 200, body: { data: [{ id: 9, t: 'y' }, { id: 2, t: 'z' }], count: 99 } } };
  assert.deepEqual(diffShape(shapeOf(a), shapeOf(b)), []);
  const c = { response: { status: 200, body: { data: [{ id: 1 }], count: 3 } } };
  assert.deepEqual(diffShape(shapeOf(a), shapeOf(c)), ['key gone: data[].t']);
  const d = { response: { status: 404, body: { data: [{ id: 1, t: 'x' }], count: 3 } } };
  assert.deepEqual(diffShape(shapeOf(a), shapeOf(d)), ['status 200 -> 404']);
});

test('definitions are validated', () => {
  const ok = { id: 'a-b', title: 't', request: { method: 'GET', path: '/rest/v1/x' }, display: { curl: 'auto', 'basefyio-js': 'x' } };
  validateDefinition(ok, 'a-b.json');
  assert.throws(() => validateDefinition({ ...ok, id: 'A b' }), EvidenceError);
  assert.throws(() => validateDefinition({ ...ok, display: { curl: 'auto' } }), /basefyio-js/);
  assert.throws(() => validateDefinition(ok, 'other.json'), /file name/);
});

// End to end against a local server: record, check, mutate, refuse.
function startServer(handler) {
  return new Promise((resolve) => {
    const s = createServer(handler);
    s.listen(0, '127.0.0.1', () => resolve(s));
  });
}

async function withEnv(vars, fn) {
  const logs = [];
  const log = console.log, err = console.error;
  console.log = (...a) => logs.push(a.join(' '));
  console.error = (...a) => logs.push(a.join(' '));
  try { return { code: await fn(), logs }; } finally { console.log = log; console.error = err; }
}

test('end to end against a local server: record, check, drift, and refuse to write a leak', async () => {
  let mode = 'normal';
  const server = await startServer((req, res) => {
    if (req.url === '/api/health') { res.setHeader('content-type', 'application/json'); return res.end('{"release":{"version":"9.9.9"}}'); }
    res.setHeader('content-type', 'application/json');
    res.setHeader('set-cookie', 'sid=abc');
    res.setHeader('x-max-rows', '1000');
    res.setHeader('server', 'internal-proxy-7');
    if (mode === 'leak') return res.end(JSON.stringify({ data: [{ hint: '...' + ANON.slice(10, 30) + '...' }] }));
    if (mode === 'shape') return res.end(JSON.stringify({ data: [{ id: 1 }], count: 1 }));
    res.end(JSON.stringify({ data: [{ id: 1, title: 'A', owner: 'someone@gmail.com', ip: '203.0.113.9', echo: req.headers.apikey }], count: 1 }));
  });
  const port = server.address().port;
  const dir = mkdtempSync(join(tmpdir(), 'evidence-test-'));
  const reqs = join(dir, 'requests'), out = join(dir, 'out');
  mkdirSync(reqs);
  writeFileSync(join(reqs, 'demo.json'), JSON.stringify({
    id: 'demo', title: 'Demo',
    request: { method: 'GET', path: '/rest/v1/books', query: { select: 'id,title' }, headers: { apikey: '<anon-key>' } },
    display: { curl: 'auto', 'basefyio-js': "await basefyio.from('books').select('id, title');" },
  }));
  const env = { BASEFYIO_API_URL: `http://127.0.0.1:${port}`, BASEFYIO_ANON_KEY: ANON, BASEFYIO_SERVICE_KEY: SERVICE };
  const args = ['--requests', reqs, '--out', out, '--pace', '0'];
  try {
    // dry run writes nothing
    let r = await withEnv(env, () => main([...args, '--dry-run'], env));
    assert.equal(r.code, 0);
    assert.deepEqual(readdirSync(dir).filter((n) => n === 'out'), []);

    r = await withEnv(env, () => main(args, env));
    assert.equal(r.code, 0, r.logs.join('\n'));
    const text = readFileSync(join(out, 'demo.json'), 'utf8');
    const doc = JSON.parse(text);
    assert.equal(doc.platformVersion, '9.9.9');
    assert.equal(doc.response.headers['x-max-rows'], '1000');
    assert.equal(doc.response.headers['set-cookie'], undefined);
    assert.equal(doc.response.headers.server, undefined);
    assert.ok(!text.includes(ANON) && !text.includes('gmail.com') && !text.includes('203.0.113.9') && !text.includes('127.0.0.1'));
    assert.equal(doc.response.body.data[0].echo, '<anon-key>');
    assert.match(doc.display.curl, /curl '<project-url>\/rest\/v1\/books\?select=id,title'/);
    assert.ok(!r.logs.join('\n').includes(ANON));

    r = await withEnv(env, () => main([...args, '--check'], env));
    assert.equal(r.code, 0, r.logs.join('\n'));

    mode = 'shape';
    r = await withEnv(env, () => main([...args, '--check'], env));
    assert.equal(r.code, 1);
    assert.match(r.logs.join('\n'), /key gone: data\[\]\.title/);

    mode = 'leak';
    rmSync(join(out, 'demo.json'));
    r = await withEnv(env, () => main(args, env));
    assert.equal(r.code, 1);
    assert.match(r.logs.join('\n'), /refusing to write/);
    assert.deepEqual(readdirSync(out), [], 'no file may be written when a secret would survive');
    assert.ok(!r.logs.join('\n').includes(ANON.slice(10, 30)));
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a request that changes data is refused without --allow-writes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'evidence-test-'));
  writeFileSync(join(dir, 'w.json'), JSON.stringify({
    id: 'w', title: 'W', mutates: true,
    request: { method: 'POST', path: '/rest/v1/books', headers: { apikey: '<anon-key>' }, body: { a: 1 } },
    display: { curl: 'auto', 'basefyio-js': 'x' },
  }));
  const env = { BASEFYIO_API_URL: 'http://127.0.0.1:9', BASEFYIO_ANON_KEY: ANON };
  const r = await withEnv(env, () => main(['--requests', dir, '--out', join(dir, 'o'), '--pace', '0'], env));
  assert.equal(r.code, 1);
  assert.match(r.logs.join('\n'), /--allow-writes/);
  rmSync(dir, { recursive: true, force: true });
});

test('encoded and disguised forms of a secret are redacted or refused', () => {
  const r = mk();
  const b64 = (s) => Buffer.from(s).toString('base64');
  const forms = {
    basic: 'Basic ' + b64('user:' + ANON),
    unaligned: b64('x' + ANON),
    unaligned2: b64('xy' + ANON),
    hex: Buffer.from(ANON).toString('hex'),
    reversed: [...ANON].reverse().join(''),
    dashed: [...ANON].join('-'),
  };
  for (const [name, v] of Object.entries(forms)) {
    const out = JSON.stringify(r.deep({ v }));
    const leaks = r.findLeaks(out);
    const gone = !out.includes(v.replace(/^Basic /, ''));
    assert.ok(gone || leaks.length > 0, `${name}: neither redacted nor refused`);
  }
  // The gate on its own (no redaction first) must refuse every form.
  for (const [name, v] of Object.entries(forms)) {
    assert.ok(r.findLeaks(JSON.stringify({ v })).length > 0, `${name}: findLeaks missed it`);
  }
  // A key split across five fields in 11-character pieces.
  const pieces = ANON.match(/.{1,11}/g).slice(0, 5);
  assert.ok(r.findLeaks(JSON.stringify(Object.fromEntries(pieces.map((p, i) => ['f' + i, p])))).length > 0, 'split key');
  assert.ok(!r.deep({ v: forms.basic }).v.includes('dXNlcjpi'), 'Basic header is redacted');
});

test('placeholders in request.query are substituted before encoding', async () => {
  let seen = '';
  const server = await startServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url === '/api/health') return res.end('{"release":{"version":"9.9.9"}}');
    seen = req.url;
    res.end('{"ok":true}');
  });
  const dir = mkdtempSync(join(tmpdir(), 'evidence-test-'));
  mkdirSync(join(dir, 'r'));
  writeFileSync(join(dir, 'r', 'q.json'), JSON.stringify({
    id: 'q', title: 'Q',
    request: { method: 'GET', path: '/rest/v1/t', query: { apikey: '<anon-key>', select: '*' } },
    display: { curl: 'auto', 'basefyio-js': 'x' },
  }));
  const env = { BASEFYIO_API_URL: `http://127.0.0.1:${server.address().port}`, BASEFYIO_ANON_KEY: ANON };
  try {
    const r = await withEnv(env, () => main(['--requests', join(dir, 'r'), '--out', join(dir, 'o'), '--pace', '0'], env));
    assert.ok(seen.includes('apikey=' + encodeURIComponent(ANON)), `server saw ${seen.replace(ANON, '<KEY>')}`);
    assert.equal(r.code, 0, r.logs.join('\n'));
    assert.ok(!readFileSync(join(dir, 'o', 'q.json'), 'utf8').includes(ANON));
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('--check and --dry-run never send a mutating request, even with --allow-writes', async () => {
  const methods = [];
  const server = await startServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url === '/api/health') return res.end('{"release":{"version":"9.9.9"}}');
    methods.push(req.method);
    res.end('{"ok":true}');
  });
  const dir = mkdtempSync(join(tmpdir(), 'evidence-test-'));
  mkdirSync(join(dir, 'r'));
  writeFileSync(join(dir, 'r', 'w.json'), JSON.stringify({
    id: 'w', title: 'W', mutates: true,
    request: { method: 'POST', path: '/rest/v1/t', headers: { apikey: '<service-key>' }, body: { a: 1 } },
    display: { curl: 'auto', 'basefyio-js': 'x' },
  }));
  const env = { BASEFYIO_API_URL: `http://127.0.0.1:${server.address().port}`, BASEFYIO_SERVICE_KEY: SERVICE };
  try {
    for (const flag of ['--check', '--dry-run']) {
      await withEnv(env, () => main(['--requests', join(dir, 'r'), '--out', join(dir, 'o'), '--pace', '0', flag, '--allow-writes'], env));
    }
    assert.deepEqual(methods, [], `the server saw ${methods.join(',')}`);
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('values under credential-named keys are redacted, and a fully percent-encoded secret is caught', () => {
  const r = mk();
  const out = r.deep({ password: 'hunter2hunter2', access_token: 'abc', token_type: 'bearer', apikey: '<anon-key>' });
  assert.equal(out.password, '<redacted>');
  assert.equal(out.access_token, '<redacted>');
  assert.equal(out.token_type, 'bearer');
  assert.equal(out.apikey, '<anon-key>');
  const pct = [...SERVICE].map((c) => '%' + c.charCodeAt(0).toString(16)).join('');
  assert.ok(r.findLeaks(JSON.stringify({ v: pct })).length > 0);
});
