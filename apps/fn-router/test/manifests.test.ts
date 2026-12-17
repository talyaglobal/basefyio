// The functions manifests stay consistent with the driver (security re-review 2026-12-15, N2/N4/N6/N7).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';

const dir = path.resolve(import.meta.dirname, '../../../deploy/k8s/functions');
const read = (f: string) => readFileSync(path.join(dir, f), 'utf8');
const router = read('router.yaml');
const env = (name: string) => {
  const m = new RegExp(`name: ${name}, value: "?([^"}]+?)"? }`).exec(router);
  assert.ok(m, `${name} in router.yaml`);
  return m[1].trim();
};
const cpu = (q: string) => (q.endsWith('m') ? Number(q.slice(0, -1)) / 1000 : Number(q));
const mem = (q: string) => (q.endsWith('Gi') ? Number(q.slice(0, -2)) * 1024 : q.endsWith('Mi') ? Number(q.slice(0, -2)) : NaN);
const quota = (key: string) => {
  const m = new RegExp(`^\\s+${key.replace('.', '\\.')}: "?([^"\\n]+)"?$`, 'm').exec(read('sandboxes.yaml'));
  assert.ok(m, key);
  return m[1].trim();
};

test('N4: the router evicts before the namespace quota refuses a pod', () => {
  const rc = read('runtimeclass.yaml');
  const overheadCpu = cpu(/cpu: (\S+)/.exec(rc)![1]);
  const overheadMem = mem(/memory: (\S+)/.exec(rc)![1]);
  const sandboxes = Number(env('FN_K8S_MAX_PODS'));
  const builds = Number(env('FN_K8S_MAX_BUILDS'));
  const pods = [
    { n: sandboxes, cpuReq: cpu(env('FN_K8S_SANDBOX_CPU_REQUEST')), memReq: mem(env('FN_K8S_SANDBOX_MEMORY_REQUEST')), cpuLim: cpu(env('FN_K8S_SANDBOX_CPU')), memLim: mem(env('FN_K8S_SANDBOX_MEMORY')), disk: mem(env('FN_K8S_SANDBOX_SCRATCH')) },
    { n: builds, cpuReq: cpu(env('FN_K8S_BUILD_CPU_REQUEST')), memReq: mem(env('FN_K8S_BUILD_MEMORY_REQUEST')), cpuLim: cpu(env('FN_K8S_BUILD_CPU')), memLim: mem(env('FN_K8S_BUILD_MEMORY')), disk: mem(env('FN_K8S_BUILD_SCRATCH')) },
  ];
  const sum = (f: (p: (typeof pods)[number]) => number) => pods.reduce((t, p) => t + p.n * f(p), 0);
  assert.ok(sandboxes + builds <= Number(quota('pods')), 'pods');
  assert.ok(sum((p) => p.cpuReq + overheadCpu) <= cpu(quota('requests.cpu')), 'requests.cpu');
  assert.ok(sum((p) => p.memReq + overheadMem) <= mem(quota('requests.memory')), 'requests.memory');
  assert.ok(sum((p) => p.cpuLim + overheadCpu) <= cpu(quota('limits.cpu')), 'limits.cpu');
  assert.ok(sum((p) => p.memLim + overheadMem) <= mem(quota('limits.memory')), 'limits.memory');
  assert.ok(sum((p) => p.disk) <= mem(quota('requests.ephemeral-storage')), 'requests.ephemeral-storage');
  assert.ok(sum((p) => 2 * p.disk) <= mem(quota('limits.ephemeral-storage')), 'limits.ephemeral-storage');
});

test('N2: function pods get no DNS egress; N6: gVisor is required by admission; N7: images by digest', () => {
  const np = read('networkpolicies.yaml');
  const fnPods = np.slice(np.indexOf('name: fn-pods'), np.indexOf('name: fn-router, namespace: fn-system'));
  assert.ok(fnPods.length > 0);
  assert.ok(!/port: 53/.test(fnPods), 'sandboxes reach no DNS server');
  assert.match(env('FN_K8S_PIN_HOSTS'), /fn-egress\.fn-system\.svc/);
  assert.equal(env('FN_K8S_RUNTIME_CLASS'), 'gvisor-fn');
  const adm = read('admission.yaml');
  assert.match(adm, /runtimeClassName == 'gvisor-fn'/);
  assert.match(adm, /kubernetes\.io\/metadata\.name: fn-sandboxes/);
  assert.match(read('kustomization.yaml'), /- admission\.yaml/);
  assert.match(env('FN_K8S_IMAGE'), /@sha256:[0-9a-f]{64}$/);
  assert.match(read('kustomization.yaml'), /digest: sha256:[0-9a-f]{64}/);
  assert.ok(!/image: (?!basefyio-fn-router\b)\S+:(?!.*@sha256)/.test(read('router.yaml') + read('egress.yaml')), 'no image by tag');
});

const hasKubectl = spawnSync('kubectl', ['version', '--client'], { stdio: 'ignore' }).status === 0;

test('L5/M2: render.sh fills the API server and cluster public addresses and fails closed on any placeholder', { skip: !hasKubectl }, () => {
  const render = (d: string, env: Record<string, string>) => spawnSync('bash', [path.join(d, 'render.sh')], { env: { PATH: process.env.PATH, ...env }, encoding: 'utf8' });
  // Unset or malformed: refused, nothing printed.
  for (const env of [{}, { FN_API_SERVER_CIDRS: '10.0.0.1/32' }, { FN_API_SERVER_CIDRS: 'x', FN_CLUSTER_PUBLIC_CIDRS: '5.9.10.0/24' }]) {
    const r = render(dir, env);
    assert.notEqual(r.status, 0);
    assert.equal(r.stdout, '');
  }
  const env = { FN_API_SERVER_CIDRS: '10.0.0.2/32,10.0.0.3/32', FN_CLUSTER_PUBLIC_CIDRS: '5.9.10.0/24,2a01:4f8:1:2::/64' };
  // Placeholder (zeros) digests are refused. The repository now pins real digests (pilot install), so the
  // placeholder is put back in a copy.
  const zeros = mkdtempSync(path.join(tmpdir(), 'fn-manifests-zeros-'));
  cpSync(dir, zeros, { recursive: true });
  for (const f of ['kustomization.yaml', 'router.yaml']) {
    writeFileSync(path.join(zeros, f), readFileSync(path.join(zeros, f), 'utf8').replace(/sha256:[0-9a-f]{64}/g, `sha256:${'0'.repeat(64)}`));
  }
  assert.notEqual(render(zeros, env).status, 0);
  rmSync(zeros, { recursive: true, force: true });
  // With digests set, the output carries the addresses and no placeholder.
  const copy = mkdtempSync(path.join(tmpdir(), 'fn-manifests-'));
  cpSync(dir, copy, { recursive: true });
  for (const f of ['kustomization.yaml', 'router.yaml']) {
    writeFileSync(path.join(copy, f), readFileSync(path.join(copy, f), 'utf8').replace(/sha256:[0-9a-f]{64}/g, `sha256:${'b'.repeat(64)}`));
  }
  const r = render(copy, env);
  // A test install beside the real one (Stage 8): other namespaces, no RuntimeClass, no ingest.
  const t = render(copy, {
    ...env,
    FN_SYSTEM_NAMESPACE: 'basefyio-fn-test-sys',
    FN_SANDBOX_NAMESPACE: 'basefyio-fn-test',
    FN_SKIP_RUNTIMECLASS: '1',
    FN_INGEST_URL: 'none',
  });
  const bad = render(copy, { ...env, FN_SYSTEM_NAMESPACE: 'Bad_NS' });
  rmSync(copy, { recursive: true, force: true });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!/192\.0\.2\./.test(r.stdout));
  assert.match(r.stdout, /cidr: 10\.0\.0\.2\/32/);
  assert.match(r.stdout, /cidr: 10\.0\.0\.3\/32/);
  // A NetworkPolicy `except` must lie inside its 0.0.0.0/0 block (the API server refuses an IPv6 entry there):
  // IPv4 addresses only in the policy, every address in the proxy's deny list.
  assert.match(r.stdout, /- 0\.0\.0\.0\/8\n\s+- 5\.9\.10\.0\/24\n/);
  assert.ok(!/except:[^\n]*\n(\s+- [^\n]+\n)*\s+- 2a01:/.test(r.stdout), 'no IPv6 entry in an IPv4 except list');
  assert.match(r.stdout, /FN_EGRESS_DENY_CIDRS\n\s+value: 5\.9\.10\.0\/24,2a01:4f8:1:2::\/64/);
  assert.match(r.stdout, /kind: RuntimeClass/);

  assert.equal(t.status, 0, t.stderr);
  assert.ok(!/(?<![\w-])fn-(system|sandboxes)(?![\w-])/.test(t.stdout), 'every namespace name replaced');
  assert.ok(!/kind: RuntimeClass/.test(t.stdout));
  assert.match(t.stdout, /fn-egress\.basefyio-fn-test-sys\.svc/);
  assert.match(t.stdout, /name: fn-sandbox-pods-basefyio-fn-test\n/);
  assert.match(t.stdout, /policyName: fn-sandbox-pods-basefyio-fn-test\n/);
  assert.match(t.stdout, /kubernetes\.io\/metadata\.name: basefyio-fn-test\n/);
  assert.match(t.stdout, /name: FN_INGEST_URL\n\s+value: ""/);
  assert.notEqual(bad.status, 0);
  assert.equal(bad.stdout, '');
});

test('L1: admission also guards updates of function pods', () => {
  const adm = read('admission.yaml');
  assert.match(adm, /operations: \[CREATE, UPDATE\]/);
  assert.match(adm, /oldObject\.spec\.containers\.map\(c, c\.image\)/);
});

test('Stage 17: fn-egress reaches the safe TCP ports on public addresses only, never a mail port, and the pooler on 6432', async () => {
  const { SAFE_TCP_PORTS, MAIL_PORTS } = await import('../src/fn-wire.ts');
  const np = read('networkpolicies.yaml');
  const eg = np.slice(np.indexOf('name: fn-egress, namespace: fn-system'));
  const ports = [...eg.matchAll(/port: (\d+), protocol: TCP/g)].map((m) => Number(m[1]));
  for (const p of SAFE_TCP_PORTS) assert.ok(ports.includes(p), `port ${p} in the fn-egress policy`);
  for (const p of MAIL_PORTS) assert.ok(!ports.includes(p), `mail port ${p} never in the fn-egress policy`);
  // Every 0.0.0.0/0 block excepts the private ranges and the cluster's public addresses.
  const blocks = [...eg.matchAll(/cidr: 0\.0\.0\.0\/0\n\s+(?:#[^\n]*\n\s+)*except: \[([^\]]+)\]/g)].map((m) => m[1]);
  assert.equal(blocks.length, 2);
  for (const b of blocks) for (const c of ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '100.64.0.0/10', '169.254.0.0/16', '127.0.0.0/8', '192.0.2.2/32']) assert.ok(b.includes(c), c);
  // The pooler route: the api pods of basefyio-app on 6432 only.
  assert.match(eg, /podSelector: \{ matchLabels: \{ app: api \} \}\n\s+ports: \[\{ port: 6432, protocol: TCP \}\]/);
  // The sandboxes still reach the proxy only.
  const fnPods = np.slice(np.indexOf('name: fn-pods'), np.indexOf('name: fn-router, namespace: fn-system'));
  assert.ok(!/6432|5432|ipBlock/.test(fnPods));
  // The database route is off unless render.sh sets it.
  assert.match(read('egress.yaml'), /\{ name: FN_EGRESS_DB_UPSTREAM, value: "none" \}/);
});

test('Stage 17: render.sh sets the database route only when asked, and refuses a malformed one', { skip: !hasKubectl }, () => {
  const copy = mkdtempSync(path.join(tmpdir(), 'fn-manifests-db-'));
  cpSync(dir, copy, { recursive: true });
  const render = (env: Record<string, string>) =>
    spawnSync('bash', [path.join(copy, 'render.sh')], {
      env: { PATH: process.env.PATH, FN_API_SERVER_CIDRS: '10.0.0.2/32', FN_CLUSTER_PUBLIC_CIDRS: '5.9.10.0/24', ...env },
      encoding: 'utf8',
    });
  const off = render({});
  const on = render({ FN_DB_UPSTREAM: 'pgbouncer.basefyio-app.svc:6432', FN_DB_SERVERNAME: 'db.basefyio.com', FN_DB_CA_SECRET: 'fn-db-ca' });
  const bad = [render({ FN_DB_UPSTREAM: 'pgbouncer;rm' }), render({ FN_DB_SERVERNAME: 'db.basefyio.com' }), render({ FN_DB_UPSTREAM: 'a:1', FN_DB_CA_SECRET: 'Bad/Name' })];
  rmSync(copy, { recursive: true, force: true });
  assert.equal(off.status, 0, off.stderr);
  assert.match(off.stdout, /name: FN_EGRESS_DB_UPSTREAM\n\s+value: none/);
  assert.equal(on.status, 0, on.stderr);
  assert.match(on.stdout, /name: FN_EGRESS_DB_UPSTREAM\n\s+value: pgbouncer\.basefyio-app\.svc:6432/);
  assert.match(on.stdout, /name: FN_EGRESS_DB_SERVERNAME\n\s+value: db\.basefyio\.com/);
  assert.match(on.stdout, /name: FN_EGRESS_DB_CA\n\s+value: \/etc\/fn-db-ca\/ca\.crt/);
  assert.match(on.stdout, /secretName: fn-db-ca/);
  assert.match(on.stdout, /mountPath: \/etc\/fn-db-ca\n\s+name: db-ca\n\s+readOnly: true/);
  // The rendered policy puts the cluster's public address into both public blocks.
  assert.equal([...on.stdout.matchAll(/- 0\.0\.0\.0\/8\n\s+- 5\.9\.10\.0\/24\n/g)].length, 2);
  for (const b of bad) {
    assert.notEqual(b.status, 0);
    assert.equal(b.stdout, '');
  }
});
