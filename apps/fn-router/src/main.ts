/**
 * Entry point. FN_ROLE=router (default) or egress. Runs on Node 24 with type stripping; no dependencies.
 */
import { createRouter } from './router.ts';
import { createEgressProxy, DEFAULT_BUILD_HOSTS } from './egress.ts';

const role = process.env.FN_ROLE ?? 'router';
const list = (v: string | undefined) => (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);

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
  server = createEgressProxy({
    key,
    buildHosts: list(process.env.FN_BUILD_HOSTS).length ? list(process.env.FN_BUILD_HOSTS) : DEFAULT_BUILD_HOSTS,
    maxConnectionsPerProject: Number(process.env.FN_EGRESS_MAX_CONNECTIONS ?? 64),
    testPublicAddresses: testPublic,
    allowedPorts: list(process.env.FN_EGRESS_TEST_PORTS).length ? [80, 443, ...list(process.env.FN_EGRESS_TEST_PORTS).map(Number)] : undefined,
  });
  port = Number(process.env.PORT ?? 3128);
} else {
  server = createRouter({
    key: process.env.FN_ROUTER_KEY ?? '',
    runtimeUrls: list(process.env.FN_RUNTIME_URLS),
    runtimeToken: process.env.FN_RUNTIME_TOKEN ?? '',
    ingestUrl: process.env.FN_INGEST_URL || undefined,
  });
  port = Number(process.env.PORT ?? 8080);
}

server.keepAliveTimeout = 65_000;
server.listen(port, process.env.HOST ?? '0.0.0.0', () => console.log(`fn-${role} listening on ${port}`));
const stop = () => {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 20_000).unref();
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
