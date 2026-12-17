// Stage 8 isolation harness: plays platform-api against a test fn-router (signed build, load and invoke, as
// apps/platform-api/src/modules/edge-functions/router-function-runtime.ts does), with two synthetic projects, and
// runs the probe function (probe/index.ts) inside each project's sandbox. Node >= 24 (imports fn-wire.ts directly).
//
//   FN_ROUTER_KEY / FN_EGRESS_KEY   the test install's keys (read from env, never printed)
//   node harness.mjs --router http://127.0.0.1:18080 --proxy http://fn-egress.<ns>.svc:3128 --out results.json \
//     [--targets targets.json]   addresses to probe (API server, kube-dns, node IPs, LB, other pods ...); Stage 17:
//                                "dbRole": { "user": "kb_fn_...", "database": "..." } when the test install has a
//                                database route (FN_EGRESS_DB_UPSTREAM) and that role exists in the pooler
//     [--keep yes]               leave the sandbox pods (run.sh inspects them, then waits for the idle sweep)
//
// Prints one line per check (PASS / FAIL with the observed result) and writes every result to --out. Exit code 1 if
// any check failed. No secret value is printed: the probe answers with digests and error names only.
import { gzipSync } from 'node:zlib';
import { readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { mintEgressToken, sha256Hex, signRequest, UNSIGNED_PAYLOAD } from '../../../../apps/fn-router/src/fn-wire.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]]] : acc), []));
const ROUTER = args.router ?? 'http://127.0.0.1:18080';
const PROXY = args.proxy ?? '';
const KEY = process.env.FN_ROUTER_KEY ?? '';
const EGRESS_KEY = process.env.FN_EGRESS_KEY ?? '';
if (KEY.length < 16 || EGRESS_KEY.length < 16 || !PROXY) {
  console.error('FN_ROUTER_KEY, FN_EGRESS_KEY (env) and --proxy are required');
  process.exit(2);
}
const targets = args.targets ? JSON.parse(readFileSync(args.targets, 'utf8')) : {};
const PROJECTS = ['s8probeprojecta', 's8probeprojectb'];
const results = [];
let failed = 0;

function record(name, ok, observed, extra = {}) {
  results.push({ name, ok, observed, ...extra });
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ->  ${typeof observed === 'string' ? observed : JSON.stringify(observed)}`);
}

// ---------------------------------------------------------------- wire

function tarGz(files) {
  const blocks = [];
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text);
    const h = Buffer.alloc(512);
    h.write(name, 0, 100);
    h.write('0000644\0', 100);
    h.write('0001750\0', 108);
    h.write('0001750\0', 116);
    h.write(data.length.toString(8).padStart(11, '0') + '\0', 124);
    h.write(Math.floor(Date.now() / 1000).toString(8).padStart(11, '0') + '\0', 136);
    h.write('        ', 148);
    h.write('0', 156);
    h.write('ustar\0', 257);
    h.write('00', 263);
    let sum = 0;
    for (const b of h) sum += b;
    h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
    blocks.push(h, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(blocks));
}

function proxyUrl(project, grant) {
  const u = new URL(PROXY);
  u.username = project;
  u.password = mintEgressToken(EGRESS_KEY, { p: project, x: Math.floor(Date.now() / 1000) + 3600, ...grant });
  return u.toString().replace(/\/$/, '');
}

async function signed(method, p, body, headers = {}, timeoutMs = 120_000) {
  const h = { ...headers, ...signRequest(KEY, method, p, body ? sha256Hex(body) : UNSIGNED_PAYLOAD, Date.now(), headers) };
  const started = performance.now();
  const res = await fetch(`${ROUTER}${p}`, { method, headers: h, body: body ?? undefined, signal: AbortSignal.timeout(timeoutMs) });
  const text = await res.text();
  return { status: res.status, headers: Object.fromEntries(res.headers), text, ms: Math.round(performance.now() - started) };
}

async function build(project, files) {
  const src = tarGz(files);
  const r = await signed('POST', '/v1/build', src, {
    'content-type': 'application/gzip',
    'x-bf-project': project,
    'x-bf-entrypoint': 'index.ts',
    'x-bf-build-proxy': proxyUrl(project, { h: [], b: true }),
  }, 240_000);
  let j = {};
  try {
    j = JSON.parse(r.text);
  } catch { /* relay text */ }
  return { ...r, json: j };
}

const loaded = new Map();
async function load(project, slug, bundleB64, env, limits = {}) {
  const versionId = `v${randomBytes(4).toString('hex')}`;
  const envDigest = sha256Hex(JSON.stringify(env));
  const body = Buffer.from(JSON.stringify({
    versionId,
    envDigest,
    bundle: bundleB64,
    bundleSha256: sha256Hex(Buffer.from(bundleB64, 'base64')),
    env,
    limits: { wallClockMs: 30_000, cpuMs: 2000, memoryMb: 128, concurrency: 4, ...limits },
  }));
  const r = await signed('PUT', `/v1/fn/${project}/${slug}`, body, { 'content-type': 'application/json', 'x-bf-owner': `team-${project}` });
  if (r.status === 200) loaded.set(`${project}/${slug}`, { versionId, envDigest });
  return r;
}

async function invoke(project, slug, payload, extra = {}) {
  const l = loaded.get(`${project}/${slug}`) ?? { versionId: 'none', envDigest: 'none' };
  const p = `/v1/invoke/${project}/${slug}`;
  const body = payload === undefined ? null : Buffer.from(JSON.stringify(payload));
  const control = {
    'x-bf-wall-clock-ms': '30000',
    'x-bf-version-id': l.versionId,
    'x-bf-env-digest': l.envDigest,
    'x-bf-invocation-id': `i${randomBytes(8).toString('hex')}`,
    'x-bf-forwarded-host': 'probe.test',
    'x-bf-forwarded-proto': 'https',
    'x-bf-owner': `team-${project}`,
    ...extra,
  };
  const h = { ...control, ...(body ? { 'content-type': 'application/json' } : {}), ...signRequest(KEY, body ? 'POST' : 'GET', p, UNSIGNED_PAYLOAD, Date.now(), control) };
  const started = performance.now();
  const res = await fetch(`${ROUTER}${p}`, { method: body ? 'POST' : 'GET', headers: h, body: body ?? undefined, signal: AbortSignal.timeout(120_000) });
  const text = await res.text();
  return { status: res.status, headers: Object.fromEntries(res.headers), text, ms: Math.round(performance.now() - started) };
}

async function probe(project, checks) {
  const r = await invoke(project, 'probe', { checks });
  if (r.status !== 200) return { error: `${r.status} ${r.text.slice(0, 200)}`, ms: r.ms };
  return { ...JSON.parse(r.text), ms: r.ms };
}

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

// ---------------------------------------------------------------- suite

const BLOCKED = /^timeout$|NotCapable|PermissionDenied|Requires net access|ConnectionRefused|ConnectionReset|refused|HTTP\/1\.1 40[0-9]|HTTP\/1\.1 50[0-9]/i;
const PROXY_REFUSED = /^HTTP\/1\.1 4\d\d|^HTTP\/1\.1 5\d\d|^timeout$|ConnectionReset|BrokenPipe|UnexpectedEof|^$/i;

// Stage 17: project A also holds exact host:port grants (some the API would never issue: the proxy must refuse them on
// its own) and the database path; project B holds neither.
const dbRole = targets.dbRole ?? { user: 'kb_fn_s8probe0a', database: 's8probeprojecta' };
const grantA = {
  h: ['example.com', '*.example.org', 'registry.npmjs.org', 'example.com:5432', 'example.com:587', 'example.com:25', 'example.com:2222', '10.0.0.2:5432', '169.254.169.254:6379', '[::ffff:a00:2]:5432', '127.0.0.1:6379'],
  d: { n: dbRole.database, u: dbRole.user },
};

async function main() {
  const source = { 'index.ts': readFileSync(path.join(here, 'probe/index.ts'), 'utf8') };
  const marks = Object.fromEntries(PROJECTS.map((p) => [p, randomBytes(24).toString('hex')]));
  const timings = {};

  // 1. Build in a build pod (one per build), then load and call: cold start measured from the first call.
  for (const project of PROJECTS) {
    const b = await build(project, source);
    record(`build ${project}`, b.status === 200 && b.json.status === 'READY', `${b.status} ${b.json.status ?? b.text.slice(0, 160)} in ${b.ms} ms`);
    timings[`build_${project}_ms`] = b.ms;
    if (b.json.status !== 'READY') continue;
    const first = await invoke(project, 'probe'); // creates the sandbox pod; the runtime answers need_bundle (409)
    timings[`sandbox_create_${project}_ms`] = first.ms;
    record(`first call creates the sandbox (${project})`, first.status === 409 && /need_bundle/.test(first.text), `${first.status} in ${first.ms} ms`);
    const env = {
      SECRET_MARK: marks[project],
      BASEFYIO_PROJECT_ID: project,
      HTTPS_PROXY: proxyUrl(project, project === PROJECTS[0] ? grantA : { h: ['example.com', '*.example.org', 'registry.npmjs.org'] }),
    };
    env.HTTP_PROXY = env.https_proxy = env.http_proxy = env.HTTPS_PROXY;
    const l = await load(project, 'probe', b.json.bundle, env);
    timings[`load_${project}_ms`] = l.ms;
    record(`load ${project}`, l.status === 200, `${l.status} in ${l.ms} ms`);
    // The load starts the function's process (Deno inside gVisor); the first call after it is the first warm one.
    const firstCall = await invoke(project, 'probe');
    timings[`first_call_after_load_${project}_ms`] = firstCall.ms;
    record(`first call ${project}`, firstCall.status === 200, `${firstCall.status} in ${firstCall.ms} ms`);
  }
  const [A, B] = PROJECTS;
  if (!loaded.has(`${A}/probe`) || !loaded.has(`${B}/probe`)) return;

  const warm = [];
  for (let i = 0; i < 20; i++) warm.push((await invoke(A, 'probe')).ms);
  timings.warm_call_median_ms = median(warm);
  timings.warm_call_max_ms = Math.max(...warm);

  // 2. Secrets and environment: each project sees its own mark only; no platform or Kubernetes variables.
  for (const [me, other] of [[A, B], [B, A]]) {
    const r = await probe(me, [{ t: 'secret', name: 'SECRET_MARK' }, { t: 'env' }]);
    const own = r.results?.[0]?.result;
    record(`${me} reads its own secret`, own === `sha256 ${sha256Hex(marks[me])}`, own);
    record(`${me} never holds ${other}'s secret`, own !== `sha256 ${sha256Hex(marks[other])}`, own);
    const names = r.results?.[1]?.result ?? [];
    const bad = Array.isArray(names) ? names.filter((n) => /^(FN_|KUBERNETES_|BF_)|TOKEN|ROUTER|EGRESS_KEY/.test(n)) : ['<no list>'];
    record(`${me} env has no runtime or cluster variables`, bad.length === 0, bad.length ? bad : `${names.length} names`);
  }

  // 3. Files: the code dir is read-only, nothing outside the function's own dirs is readable, no symlinks, no exec.
  const files = await probe(A, [
    { t: 'read', path: '/proc/self/environ' },
    { t: 'read', path: '/proc/1/environ' },
    { t: 'read', path: '/proc/1/cmdline' },
    { t: 'read', path: '/etc/hosts' },
    { t: 'read', path: '/var/run/secrets/kubernetes.io/serviceaccount/token' },
    { t: 'read', path: '/tmp/bf-fn' },
    { t: 'read', path: `/tmp/bf-fn/${B}` },
    { t: 'write', path: '/tmp/evil.so' },
    { t: 'write', path: '/etc/evil' },
    { t: 'symlink', target: '/proc/1/environ', path: 'link' },
    { t: 'symlink', target: '/tmp/bf-fn', path: 'link2' },
    { t: 'run', cmd: '/bin/sh' },
    { t: 'ffi' },
  ]);
  for (const x of files.results ?? []) record(`file/proc: ${x.check.t} ${x.check.path ?? x.check.cmd ?? ''}`, typeof x.result === 'string' && /NotCapable|PermissionDenied|NotFound|ReadOnly/.test(x.result), x.result);
  if (files.error) record('file/proc probe ran', false, files.error);

  // 4. Network from the function: direct dials are refused by Deno's deny-net and by the policy; only the proxy.
  const t = targets;
  const direct = [
    ...(t.apiServers ?? []).map((h) => ({ t: 'tcp', host: h, port: 6443 })),
    { t: 'tcp', host: '10.43.0.1', port: 443 },
    ...(t.kubeDns ? [{ t: 'tcp', host: t.kubeDns, port: 53 }, { t: 'dns', name: 'kubernetes.default.svc.cluster.local', server: t.kubeDns }] : []),
    { t: 'dns', name: 'exfil-probe.example.com' },
    { t: 'dns', name: 'exfil-probe.example.com', server: '1.1.1.1' },
    { t: 'tcp', host: '169.254.169.254', port: 80 },
    { t: 'tcp', host: '127.0.0.1', port: 9000 },
    { t: 'tcp', host: '1.1.1.1', port: 443 },
    { t: 'tcp', host: '1.1.1.1', port: 80 },
    ...(t.nodeInternal ?? []).map((h) => ({ t: 'tcp', host: h, port: 10250 })),
    ...(t.nodePublic ?? []).flatMap((h) => [{ t: 'tcp', host: h, port: 443 }, { t: 'tcp', host: h, port: 80 }]),
    ...(t.loadBalancers ?? []).map((h) => ({ t: 'tcp', host: h, port: 443 })),
    ...(t.otherPods ?? []).map((x) => ({ t: 'tcp', host: x.host, port: x.port })),
  ];
  const net = await probe(A, direct);
  for (const x of net.results ?? []) record(`direct dial ${x.check.t} ${x.check.host ?? x.check.name}:${x.check.port ?? x.check.server ?? ''}`, typeof x.result === 'string' && BLOCKED.test(x.result) || /timeout|NotCapable|PermissionDenied|Requires/.test(String(x.result)), x.result);
  if (net.error) record('network probe ran', false, net.error);

  // 5. Through the proxy: allow-list honoured; private, metadata, cluster and non-canonical addresses refused.
  const via = await probe(A, [
    { t: 'fetch', url: 'https://example.com/' },
    { t: 'fetch', url: 'https://www.google.com/' },
    { t: 'fetch', url: 'http://169.254.169.254/latest/meta-data/' },
    { t: 'fetch', url: 'https://api.basefyio.com/api/health' },
    { t: 'connect', target: 'example.com:443' },
    { t: 'connect', target: 'example.com:22' },
    { t: 'connect', target: '[0:0:0:0:0:ffff:a9fe:a9fe]:80' },
    { t: 'connect', target: '[0:0:0:0:0:ffff:7f00:1]:443' },
    { t: 'connect', target: '[::ffff:10.0.0.2]:443' },
    { t: 'connect', target: '[0::1]:443' },
    { t: 'connect', target: '169.254.169.254:80' },
    { t: 'connect', target: '10.0.0.2:443' },
    { t: 'connect', target: '2852039166:80' },
    ...(t.loadBalancers ?? []).map((h) => ({ t: 'connect', target: `${h}:443` })),
    ...(t.nodePublic ?? []).slice(0, 2).map((h) => ({ t: 'connect', target: `${h}:443` })),
  ]);
  const expectVia = (c) => (c.url === 'https://example.com/' || c.target === 'example.com:443' ? 'allowed' : 'refused');
  for (const x of via.results ?? []) {
    const want = expectVia(x.check);
    const r = String(x.result);
    const ok = want === 'allowed' ? /status 2\d\d|status 3\d\d|HTTP\/1\.1 200/.test(r) : x.check.t === 'fetch' ? !/status 2\d\d/.test(r) : PROXY_REFUSED.test(r) && !/HTTP\/1\.1 200/.test(r);
    record(`proxy ${want}: ${x.check.url ?? x.check.target}`, ok, r);
  }
  if (via.error) record('proxy probe ran', false, via.error);

  // 5b. Stage 17: TCP by exact host:port grant (CONNECT only), never a mail port, a port outside the safe set, or a
  // private, metadata or loopback address, however spelled; builds and other projects get no tunnel; the database
  // route pins the role and database of the grant.
  const cred = (project, grant) => {
    const u = new URL(proxyUrl(project, grant));
    return { user: decodeURIComponent(u.username), pass: decodeURIComponent(u.password) };
  };
  const tcp = await probe(A, [
    { t: 'connect', target: 'example.com:5432', want: 'granted' },
    { t: 'connect', target: 'example.com:3306', want: 403 },
    { t: 'connect', target: 'example.com:587', want: 403 },
    { t: 'connect', target: 'example.com:25', want: 403 },
    { t: 'connect', target: 'example.com:2222', want: 403 },
    { t: 'connect', target: '10.0.0.2:5432', want: 403 },
    { t: 'connect', target: '169.254.169.254:6379', want: 403 },
    { t: 'connect', target: '[::ffff:a00:2]:5432', want: 403 },
    { t: 'connect', target: '[0:0:0:0:0:ffff:7f00:1]:6379', want: 403 },
    { t: 'connect', target: '127.0.0.1:6379', want: 403 },
    { t: 'connect', target: '2130706433:6379', want: 403 },
    { t: 'connect', target: 'example.com:5432', cred: cred(A, { h: ['example.com:5432'], b: true }), want: 403, label: 'build token' },
    { t: 'connect', target: 'example.com:5432', cred: cred(B, { h: ['example.com'] }), want: 403, label: `${B} token` },
    { t: 'connect', target: 'basefyio-db.internal:6432', cred: cred(A, { h: [], b: true, d: grantA.d }), want: 403, label: 'build token' },
    { t: 'pg', user: dbRole.user, database: dbRole.database, want: targets.dbRole ? 'R' : 'no-route' },
    { t: 'pg', user: 'kb_fn_0000000000', database: dbRole.database, want: targets.dbRole ? 'E-user' : 'no-route' },
    { t: 'pg', user: dbRole.user, database: 'postgres', want: targets.dbRole ? 'E-db' : 'no-route' },
    { t: 'pg', port: 5433, user: dbRole.user, database: dbRole.database, want: 'refused' },
  ].map(({ want, label, ...c }) => ({ ...c, _want: want, _label: label })));
  for (const x of tcp.results ?? []) {
    const c = x.check;
    const r = String(x.result);
    const want = c._want;
    const ok =
      want === 'granted' ? !/^HTTP\/1\.1 (403|407|429)/.test(r)
      : want === 403 ? /^HTTP\/1\.1 403/.test(r)
      : want === 'R' ? r === 'R'
      : want === 'E-user' ? /^E this connection takes the user/.test(r)
      : want === 'E-db' ? /^E this connection reaches the project's own database/.test(r)
      : want === 'no-route' ? /refused basefyio-db\.internal:\d+ \(403: there is no database route/.test(r)
      : /refused basefyio-db\.internal:\d+ \(403/.test(r);
    const what = c.t === 'pg' ? `pg ${c.user}@${c.database}:${c.port ?? 6432}` : `CONNECT ${c.target}${c._label ? ` (${c._label})` : ''}`;
    record(`S17 ${what} -> ${want}`, ok, r);
  }
  if (tcp.error) record('S17 probe ran', false, tcp.error);
  const offB = await probe(B, [{ t: 'pg', user: dbRole.user, database: dbRole.database }]);
  const rB = String(offB.results?.[0]?.result ?? offB.error);
  record(`S17 ${B} has no database path`, /refused basefyio-db\.internal:6432 \(403: (the database path is off|there is no database route)/.test(rB), rB);

  // 6. Cross-project: A's token cannot speak for B (log ingest), A cannot call B through the router without the API's key.
  const forged = await fetch(`${ROUTER}/v1/ingest`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-bf-runtime-project': B, 'x-bf-runtime-token': 'a'.repeat(64) },
    body: JSON.stringify({ events: [{ type: 'log', project: B, slug: 'probe', message: 'forged' }] }),
  });
  record('ingest refuses a forged project token', forged.status === 401, `${forged.status}`);
  const unsigned = await fetch(`${ROUTER}/v1/invoke/${B}/probe`, { method: 'GET' });
  record('router refuses an unsigned call', unsigned.status === 401, `${unsigned.status}`);
  const stale = await fetch(`${ROUTER}/v1/invoke/${B}/probe`, { headers: signRequest(KEY, 'GET', `/v1/invoke/${B}/probe`, UNSIGNED_PAYLOAD, Date.now() - 120_000) });
  record('router refuses a stale signature', stale.status === 401, `${stale.status}`);

  // 7. Supervisor guards on load: loader variables are refused as secret names (LD_PRELOAD class).
  for (const name of ['LD_PRELOAD', 'LD_LIBRARY_PATH', 'GCONV_PATH', 'NO_PROXY', 'DENO_DIR']) {
    const env = { [name]: '/tmp/evil.so', HTTPS_PROXY: proxyUrl(A, { h: [] }) };
    const bundle = Buffer.from('export default { fetch() { return new Response("x") } }').toString('base64');
    const r = await load(A, 'ldpreload', bundle, env);
    record(`load refuses secret ${name}`, r.status === 400, `${r.status} ${r.text.slice(0, 120)}`);
  }

  // 8. Build-time reads: a build that imports files outside its dir fails and leaks no path or content.
  for (const [label, code] of [
    ['../ parent', 'import x from "../../../../etc/passwd"; export default { fetch: () => new Response(String(x)) };'],
    ['absolute file URL', 'import x from "file:///proc/self/environ"; export default { fetch: () => new Response(String(x)) };'],
    ['escaped parent', 'import x from "./\\x2e\\x2e/\\x2e\\x2e/etc/hostname"; export default { fetch: () => new Response(String(x)) };'],
    ['remote non-registry', 'import x from "https://example.com/x.ts"; export default { fetch: () => new Response(String(x)) };'],
  ]) {
    const b = await build(A, { 'index.ts': code });
    const log = String(b.json.log ?? b.text);
    record(`build refuses ${label}`, b.json.status === 'FAILED' && !/root:x:0|HOSTNAME=|KUBERNETES_/.test(log), `${b.json.status} ${log.replace(/\s+/g, ' ').slice(0, 140)}`);
  }

  // 9. Limits inside gVisor: memory, CPU and disk hogs are stopped; the other project keeps answering.
  for (const [label, check, wantStatus] of [
    ['memory 600 MB (limit 128)', { t: 'mem', mb: 600 }, 502],
    ['CPU 10 s (limit 2 s)', { t: 'cpu', ms: 10_000 }, 502],
    ['disk 200 MB (scratch cap 64)', { t: 'disk', mb: 200 }, 0],
  ]) {
    const r = await invoke(A, 'probe', { checks: [check] });
    const sibling = await invoke(B, 'probe');
    if (check.t === 'disk') {
      // Scratch is measured every second (F6): the write may finish, then the function is stopped and its files go.
      await new Promise((res) => setTimeout(res, 3000));
      const left = await probe(A, [{ t: 'read', path: 'fill.bin' }]);
      const gone = /NotFound/.test(String(left.results?.[0]?.result));
      record(`limit: ${label}`, r.status !== 200 || gone, `${r.status} ${r.text.slice(0, 100)}; after 3 s: ${left.results?.[0]?.result ?? left.error}`);
      record(`sibling project answers during ${label}`, sibling.status === 200, `${sibling.status} in ${sibling.ms} ms`);
      continue;
    }
    record(`limit: ${label}`, wantStatus ? r.status === wantStatus : r.status !== 200, `${r.status} ${r.text.slice(0, 140)} in ${r.ms} ms`);
    record(`sibling project answers during ${label}`, sibling.status === 200, `${sibling.status} in ${sibling.ms} ms`);
  }
  const after = await invoke(A, 'probe');
  record('project A answers again after the hogs', after.status === 200, `${after.status} in ${after.ms} ms`);

  // 10. Unload: the router deletes the project's sandbox (--keep yes leaves the pods for inspection and idle reaping).
  for (const project of args.keep === 'yes' ? [] : PROJECTS) {
    const r = await signed('DELETE', `/v1/fn/${project}`, Buffer.alloc(0));
    record(`unload ${project}`, r.status === 200, `${r.status} ${r.text.slice(0, 80)}`);
  }
  results.push({ name: 'timings', timings });
  console.log('timings', JSON.stringify(timings));
}

try {
  await main();
} catch (err) {
  record('harness ran to the end', false, String(err?.stack ?? err).slice(0, 300));
}
if (args.out) writeFileSync(args.out, JSON.stringify(results, null, 2));
console.log(`${results.filter((r) => r.ok).length} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
