/**
 * Entry point. FN_ROLE=router (default) or egress. Runs on Node 24 with type stripping; no dependencies.
 */
import { createRouter } from './router.ts';
import { createEgressProxy, DEFAULT_BUILD_HOSTS } from './egress.ts';
import { KubernetesDriver } from './k8s-driver.ts';
import { createEgressReporter } from './egress-report.ts';
import { readFileSync } from 'node:fs';

const role = process.env.FN_ROLE ?? 'router';
const list = (v: string | undefined) => (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);

/** FN_EGRESS_DB_UPSTREAM=host:port (the pooler), FN_EGRESS_DB_CA (PEM file), FN_EGRESS_DB_SERVERNAME, FN_EGRESS_MAX_DB_CONNECTIONS. */
function dbRoute() {
  const raw = (process.env.FN_EGRESS_DB_UPSTREAM ?? '').trim();
  if (!raw || raw === 'none') return undefined;
  const m = /^([A-Za-z0-9.-]+):(\d{1,5})$/.exec(raw);
  if (!m) {
    console.error('FN_EGRESS_DB_UPSTREAM must be host:port');
    process.exit(1);
  }
  return {
    host: m[1],
    port: Number(m[2]),
    ca: process.env.FN_EGRESS_DB_CA ? readFileSync(process.env.FN_EGRESS_DB_CA) : undefined,
    servername: process.env.FN_EGRESS_DB_SERVERNAME || undefined,
    maxConnectionsPerProject: Number(process.env.FN_EGRESS_MAX_DB_CONNECTIONS ?? 5),
  };
}

let server;
let port: number;
if (role === 'egress') {
  const key = process.env.FN_EGRESS_KEY ?? '';
  if (key.length < 16) {
    console.error('FN_EGRESS_KEY (at least 16 characters) is required');
    process.exit(1);
  }
  const testPublic = list(process.env.FN_EGRESS_TEST_PUBLIC_ADDRESSES);
  if (testPublic.length) console.warn(`TEST MODE: treating ${testPublic.join(', ')} as public addresses. Never set this in production.`);
  // Egress host log (Stage 19): counts per project and host go to the API when FN_EGRESS_REPORT_URL is set.
  const reporter = process.env.FN_EGRESS_REPORT_URL ? createEgressReporter({ url: process.env.FN_EGRESS_REPORT_URL, key }) : null;
  server = createEgressProxy({
    key,
    log: (line) => {
      process.stdout.write(JSON.stringify(line) + '\n');
      reporter?.note(line);
    },
    buildHosts: list(process.env.FN_BUILD_HOSTS).length ? list(process.env.FN_BUILD_HOSTS) : DEFAULT_BUILD_HOSTS,
    maxConnectionsPerProject: Number(process.env.FN_EGRESS_MAX_CONNECTIONS ?? 64),
    testPublicAddresses: testPublic,
    // The cluster's own public node and load-balancer addresses (M2), plus the built-in private ranges.
    denyCidrs: list(process.env.FN_EGRESS_DENY_CIDRS),
    allowedPorts: list(process.env.FN_EGRESS_TEST_PORTS).length ? [80, 443, ...list(process.env.FN_EGRESS_TEST_PORTS).map(Number)] : undefined,
    // Stage 17: other TCP ports by exact host:port grant (default: the documented safe set; mail ports never), caps.
    tcpPorts: list(process.env.FN_EGRESS_TCP_PORTS).length ? list(process.env.FN_EGRESS_TCP_PORTS).map(Number) : undefined,
    maxTcpConnectionsPerProject: Number(process.env.FN_EGRESS_MAX_TCP_CONNECTIONS ?? 16),
    tcpMaxBytesPerConnection: Number(process.env.FN_EGRESS_TCP_MAX_BYTES ?? 1024 ** 3),
    tcpBytesPerHour: Number(process.env.FN_EGRESS_TCP_BYTES_PER_HOUR ?? 4 * 1024 ** 3),
    // Stage 17: the project database route (host:port of the pooler inside the cluster). Unset = no route.
    db: dbRoute(),
    // The platform route (M2): functions reach their project's API inside the cluster, never through the public LB.
    platform: process.env.FN_EGRESS_PLATFORM_UPSTREAM && process.env.FN_EGRESS_PLATFORM_HOST
      ? { host: process.env.FN_EGRESS_PLATFORM_HOST, upstream: process.env.FN_EGRESS_PLATFORM_UPSTREAM }
      : undefined,
  });
  port = Number(process.env.PORT ?? 3128);
} else {
  const runtimeToken = process.env.FN_RUNTIME_TOKEN ?? '';
  const res = (prefix: string) =>
    process.env[`${prefix}_CPU`] || process.env[`${prefix}_MEMORY`] || process.env[`${prefix}_SCRATCH`]
      ? {
          cpu: process.env[`${prefix}_CPU`] ?? '1',
          memory: process.env[`${prefix}_MEMORY`] ?? '1Gi',
          cpuRequest: process.env[`${prefix}_CPU_REQUEST`] || undefined,
          memoryRequest: process.env[`${prefix}_MEMORY_REQUEST`] || undefined,
          scratch: process.env[`${prefix}_SCRATCH`] ?? '1Gi',
        }
      : undefined;
  // FN_DRIVER=kubernetes: one sandbox pod per project (Stage 7). Anything else: the static list of runtimes.
  const driver =
    process.env.FN_DRIVER === 'kubernetes'
      ? new KubernetesDriver({
          apiUrl: process.env.FN_K8S_API_URL ?? `https://${process.env.KUBERNETES_SERVICE_HOST ?? 'kubernetes.default.svc'}:${process.env.KUBERNETES_SERVICE_PORT ?? '443'}`,
          namespace: process.env.FN_K8S_NAMESPACE ?? '',
          image: process.env.FN_K8S_IMAGE ?? '',
          master: runtimeToken,
          logSinkUrl: process.env.FN_K8S_LOG_SINK_URL ?? '',
          // Empty is refused by the driver: tenant pods never run without the sandbox runtime (N6).
          runtimeClassName: process.env.FN_K8S_RUNTIME_CLASS ?? 'gvisor-fn',
          pinHosts: list(process.env.FN_K8S_PIN_HOSTS),
          nodeSelector: { 'basefyio.com/fn': 'true' },
          tolerations: [{ key: 'basefyio.com/fn', operator: 'Equal', value: 'true', effect: 'NoSchedule' }],
          sandbox: res('FN_K8S_SANDBOX'),
          build: res('FN_K8S_BUILD'),
          imagePullSecrets: list(process.env.FN_K8S_IMAGE_PULL_SECRETS),
          env: Object.fromEntries(
            Object.entries(process.env).filter(([k, v]) => k.startsWith('FN_POD_') && v !== undefined).map(([k, v]) => [k.slice('FN_POD_'.length), v as string]),
          ),
          idleMs: Number(process.env.FN_K8S_IDLE_MS ?? 10 * 60_000),
          maxPods: Number(process.env.FN_K8S_MAX_PODS ?? 200),
          maxBuilds: Number(process.env.FN_K8S_MAX_BUILDS ?? 10),
          maxPodsPerOwner: Number(process.env.FN_K8S_MAX_PODS_PER_TEAM ?? 3),
          maxBuildsPerOwner: Number(process.env.FN_K8S_MAX_BUILDS_PER_TEAM ?? 2),
          fairIdleMs: Number(process.env.FN_K8S_FAIR_IDLE_MS ?? 15_000),
          capacityWaitMs: Number(process.env.FN_K8S_CAPACITY_WAIT_MS ?? 5_000),
          maxTeams: Number(process.env.FN_K8S_MAX_TEAMS ?? 0) || undefined,
          maxPodsPerAccount: Number(process.env.FN_K8S_MAX_PODS_PER_ACCOUNT ?? 0) || undefined,
          maxBuildsPerAccount: Number(process.env.FN_K8S_MAX_BUILDS_PER_ACCOUNT ?? 0) || undefined,
          evictIdleMs: Number(process.env.FN_K8S_EVICT_IDLE_MS ?? 60_000),
          sandboxMaxAgeMs: Number(process.env.FN_K8S_SANDBOX_MAX_AGE_MS ?? 24 * 3_600_000),
        })
      : undefined;
  server = createRouter({
    key: process.env.FN_ROUTER_KEY ?? '',
    runtimeUrls: list(process.env.FN_RUNTIME_URLS),
    runtimeToken,
    driver,
    ingestUrl: process.env.FN_INGEST_URL || undefined,
    metricsToken: process.env.FN_METRICS_TOKEN || undefined,
  });
  port = Number(process.env.PORT ?? 8080);
}

server.keepAliveTimeout = 65_000;
server.listen(port, process.env.HOST ?? '0.0.0.0', () => console.log(`fn-${role} listening on ${port}`));

// Stage 13: a rollout does not cut calls and streams in flight. On SIGTERM the listener closes (Kubernetes has already
// taken the pod out of the Service), idle keep-alive connections close, every further answer says `Connection: close`
// so callers reconnect to another replica, and the process exits as soon as nothing is in flight, at the latest after
// FN_DRAIN_MS (default 170 s: the longest call, 150 s, plus slack; terminationGracePeriodSeconds is 180).
const drainMs = Math.max(1_000, Number(process.env.FN_DRAIN_MS ?? 170_000) || 170_000);
let draining = false;
server.prependListener('request', (_req: unknown, res: { setHeader(n: string, v: string): void }) => {
  if (draining) res.setHeader('connection', 'close');
});
const stop = () => {
  if (draining) return;
  draining = true;
  console.log(`fn-${role} draining (at most ${Math.round(drainMs / 1000)} s)`);
  server.close(() => process.exit(0));
  server.closeIdleConnections?.();
  setTimeout(() => process.exit(0), drainMs).unref();
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
