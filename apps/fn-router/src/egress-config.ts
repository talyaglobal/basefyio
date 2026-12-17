/**
 * The egress proxy's settings from its environment (FN_ROLE=egress), checked at start.
 *
 * Numeric caps fail closed: a value that is set but is not a whole number in range (`10GB`, `1e`, `-1`, `0`) stops the
 * proxy at start instead of becoming NaN, which would have switched the cap off (every comparison with NaN is false).
 * An empty value counts as unset (the default).
 *
 * The TLS hop from the proxy to the database pooler is verified only with FN_EGRESS_DB_CA (the CA file the manifests
 * mount from FN_DB_CA_SECRET); without it the hop is encrypted but the pooler's certificate is not checked, and the
 * proxy says so at start.
 */
import { readFileSync } from 'node:fs';
import type { EgressOptions } from './egress.ts';

type Env = Record<string, string | undefined>;

/** A whole number from the environment within [min, max]; `def` when unset or empty; throws on anything else. */
export function envInt(env: Env, name: string, def: number, min = 1, max = Number.MAX_SAFE_INTEGER): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === '') return def;
  const v = raw.trim();
  const n = /^\d+$/.test(v) ? Number(v) : NaN;
  if (!Number.isSafeInteger(n) || n < min || n > max) throw new Error(`${name} must be a whole number from ${min} to ${max} (got ${JSON.stringify(raw)})`);
  return n;
}

const list = (v: string | undefined) => (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);

function ports(env: Env, name: string): number[] {
  return list(env[name]).map((p) => {
    if (!/^\d{1,5}$/.test(p)) throw new Error(`${name} holds a value that is not a port: ${JSON.stringify(p)}`);
    return Number(p);
  });
}

/** FN_EGRESS_DB_UPSTREAM=host:port (the pooler), FN_EGRESS_DB_CA (PEM file), FN_EGRESS_DB_SERVERNAME, FN_EGRESS_MAX_DB_CONNECTIONS. */
export function dbRouteFromEnv(env: Env, warn: (line: string) => void, readFile: (path: string) => Buffer = readFileSync): EgressOptions['db'] {
  const raw = (env.FN_EGRESS_DB_UPSTREAM ?? '').trim();
  if (!raw || raw === 'none') return undefined;
  const m = /^([A-Za-z0-9.-]+):(\d{1,5})$/.exec(raw);
  if (!m) throw new Error('FN_EGRESS_DB_UPSTREAM must be host:port');
  const port = Number(m[2]);
  if (port < 1 || port > 65535) throw new Error('FN_EGRESS_DB_UPSTREAM has an invalid port');
  const caPath = (env.FN_EGRESS_DB_CA ?? '').trim();
  if (!caPath) {
    warn(
      'WARNING: FN_EGRESS_DB_CA is not set: the TLS hop from this proxy to the database pooler is encrypted but NOT verified ' +
        "(the pooler's certificate is not checked). Mount the pooler's CA (FN_DB_CA_SECRET in deploy/k8s/functions/render.sh) to verify it.",
    );
  }
  return {
    host: m[1],
    port,
    ca: caPath ? readFile(caPath) : undefined,
    servername: env.FN_EGRESS_DB_SERVERNAME || undefined,
    maxConnectionsPerProject: envInt(env, 'FN_EGRESS_MAX_DB_CONNECTIONS', 5, 1, 1000),
  };
}

/** Every setting of the egress proxy except key, log and build hosts; throws on a malformed value. */
export function egressSettingsFromEnv(env: Env, warn: (line: string) => void = (l) => console.warn(l)): Omit<EgressOptions, 'key' | 'log'> {
  const testPublic = list(env.FN_EGRESS_TEST_PUBLIC_ADDRESSES);
  if (testPublic.length) warn(`TEST MODE: treating ${testPublic.join(', ')} as public addresses. Never set this in production.`);
  const testPorts = ports(env, 'FN_EGRESS_TEST_PORTS');
  const tcpPorts = ports(env, 'FN_EGRESS_TCP_PORTS');
  return {
    maxConnectionsPerProject: envInt(env, 'FN_EGRESS_MAX_CONNECTIONS', 64, 1, 100_000),
    testPublicAddresses: testPublic,
    // The cluster's own public node and load-balancer addresses (M2), plus the built-in private ranges.
    denyCidrs: list(env.FN_EGRESS_DENY_CIDRS),
    allowedPorts: testPorts.length ? [80, 443, ...testPorts] : undefined,
    // Stage 17: other TCP ports by exact host:port grant (default: the documented safe set; mail ports never), caps.
    tcpPorts: tcpPorts.length ? tcpPorts : undefined,
    maxTcpConnectionsPerProject: envInt(env, 'FN_EGRESS_MAX_TCP_CONNECTIONS', 16, 1, 100_000),
    tcpMaxBytesPerConnection: envInt(env, 'FN_EGRESS_TCP_MAX_BYTES', 1024 ** 3),
    tcpBytesPerHour: envInt(env, 'FN_EGRESS_TCP_BYTES_PER_HOUR', 4 * 1024 ** 3),
    // Stage 17: the project database route (host:port of the pooler inside the cluster). Unset = no route.
    db: dbRouteFromEnv(env, warn),
    // The platform route (M2): functions reach their project's API inside the cluster, never through the public LB.
    platform: env.FN_EGRESS_PLATFORM_UPSTREAM && env.FN_EGRESS_PLATFORM_HOST ? { host: env.FN_EGRESS_PLATFORM_HOST, upstream: env.FN_EGRESS_PLATFORM_UPSTREAM } : undefined,
  };
}
