// The functions manifests stay consistent with the driver (security re-review 2026-12-15, N2/N4/N6/N7).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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
