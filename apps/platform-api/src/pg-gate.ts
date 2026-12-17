/**
 * Entry point of the database gate sidecar: `node dist/pg-gate`. Same image as the API, separate
 * container; never started by the API itself. See docs/ops/network-restrictions.md.
 *
 *   PG_GATE_LISTEN_PORT     6433
 *   PG_GATE_UPSTREAM        127.0.0.1:6432   (the pooler in the same pod, over loopback TLS)
 *   PG_GATE_UPSTREAM_SOCKET the pooler's unix socket instead, e.g. /etc/pgbouncer/.s.PGSQL.6432 (needs
 *                           PGBOUNCER_UNIX_SOCKET_DIR=/etc/pgbouncer on the API); no second TLS layer inside the pod
 *   PG_GATE_POOLED_ADDRESS_RULES  enforce (default) | report: on the pooled port, report logs who an address list
 *                           would refuse and lets them through (the pooler's behaviour before the gate); TLS is
 *                           enforced either way. The direct port always enforces.
 *   PG_GATE_CERT / _KEY     /etc/pgbouncer/server.crt, /etc/pgbouncer/server.key (the shared certificate)
 *   PG_GATE_RULES_FILE      /etc/pgbouncer/gate-rules.json (written by the API when PGBOUNCER_GATE_RULES=true)
 *   PG_GATE_TLS_FILE        /etc/pgbouncer/gate-tls.json   (per-project certificates, with DB_TLS_HOST_SUFFIX)
 *   PG_GATE_STATUS_FILE     /etc/pgbouncer/gate-status.json (written by the gate, read by the API for alerts)
 *   PG_GATE_REQUIRE_PROXY   true (refuse a connection that does not start with a PROXY header); false accepts both,
 *                           so the balancer's setting can change while the gate runs (see the runbook)
 *   PG_GATE_PROXY_TRUSTED_CIDRS  the peers (balancer, nodes) whose PROXY header is believed. Unset: none, so any
 *                           connection that starts with a PROXY header is refused, and PG_GATE_REQUIRE_PROXY=true
 *                           refuses to start. The NodePorts must be reachable only from the balancer.
 *   PG_GATE_DENY_ROLES / PG_GATE_DENY_DATABASES  more platform roles and databases (comma separated) that no
 *                           project host may reach, on top of the built-in list and POSTGRES_USER / POSTGRES_DB
 *
 * Direct listener (unpooled, to PostgreSQL), off unless PG_GATE_DIRECT_LISTEN_PORT is set:
 *   PG_GATE_DIRECT_LISTEN_PORT       e.g. 6434
 *   PG_GATE_DIRECT_UPSTREAM          PostgreSQL's read-write service, host:port (plain TCP, same node only)
 *   PG_GATE_DIRECT_MAX_PER_PROJECT   3   signed-in sessions per project, per pod
 *   PG_GATE_DIRECT_MAX_PER_TEAM      6   signed-in sessions of all projects of one team, per pod
 *   PG_GATE_DIRECT_MAX_TOTAL         12  signed-in sessions per pod
 *   PG_GATE_DIRECT_MAX_PENDING_PER_HOST  2  sessions signing in on one project host, per pod
 *   PG_GATE_DIRECT_MAX_PENDING_PER_TEAM  4  sessions signing in on one team's hosts, per pod
 *   PG_GATE_DIRECT_MAX_PENDING       12  sessions signing in, per pod (each holds a PostgreSQL backend)
 *   PG_GATE_DIRECT_MAX_PENDING_PER_ADDRESS  2  per client address, only when it came from a trusted PROXY header
 *   PG_GATE_DIRECT_MAX_MOCK          1024 sign-ins of pairs that are not the project's, answered by the gate itself
 *   PG_GATE_DIRECT_MAX_HANDSHAKES    256  unfinished handshakes (before the startup packet), direct and peer port together
 *   PG_GATE_DIRECT_HANDSHAKE_TIMEOUT_MS  3000  their deadline (the pooled port keeps its 10 s and no cap)
 *   PG_GATE_DIRECT_AUTH_TIMEOUT_MS   5000  from the startup packet to the first ReadyForQuery (2000 to 15000)
 *   PG_GATE_MOCK_SECRET              the secret the mock sign-in's salts and the signed PROXY headers between gates
 *                                    derive from; the same on every replica (from a Secret). Unset: derived from the
 *                                    shared server key (PG_GATE_KEY)
 *   PG_GATE_SCRAM_ITERATIONS         4096  the mock's iteration count (PostgreSQL's scram_iterations)
 *   PG_GATE_DIRECT_CONNECTION_CHECK_MS  5000  client_connection_check_interval set at sign-in (PostgreSQL 14+; 0: not set)
 *   PG_GATE_DIRECT_NODE_CHECK        kubernetes (default) | off
 *   PG_GATE_NODE_NAME                this pod's node (Downward API spec.nodeName)
 *   PG_GATE_PG_NAMESPACE             PostgreSQL's namespace
 *   PG_GATE_PG_SELECTOR              label selector of PostgreSQL's primary pod
 *   PG_GATE_DIRECT_PEER_PORT         e.g. 6435: the port other gates pass connections to; unset: no passing on
 *   PG_GATE_POD_NAME                 this pod's name (Downward API metadata.name), so it never picks itself
 *   PG_GATE_POD_NAMESPACE            the namespace of the api pods (default: the service account's namespace)
 *   PG_GATE_PEER_SELECTOR            app=api   label selector of the api pods that run a gate
 *   PG_GATE_DIRECT_MAX_TUNNELS       256  connections this gate passes on at once (counted from the client's first byte)
 *   PG_GATE_DIRECT_TUNNEL_WAIT_MS    2000 how long a new connection may stay silent before it is closed
 *   PG_GATE_DIRECT_MAX_TUNNEL_WAITING  1024  connections waiting for their first byte
 * The direct port is always open. Off PostgreSQL's node a gate passes each new connection on, unread and still
 * encrypted, to the peer port of a gate on that node, so TLS ends only there; with no such gate it closes the
 * connection. The pooled port is not affected.
 */
import { createHash } from 'crypto';
import { readFileSync, renameSync, statSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { parseCidr } from './modules/network-restrictions/cidr';
import {
  CancelKeyRegistry,
  DenyList,
  DIRECT_DEFAULTS,
  DirectLimits,
  DirectSessions,
  HandshakeLimiter,
} from './modules/network-restrictions/gate/gate-direct';
import {
  inClusterPodFetcher,
  kubernetesLocalityCheck,
  kubernetesPeers,
  ownNamespace,
  LocalityCheck,
  noLocalityCheck,
  refusingLocalityCheck,
} from './modules/network-restrictions/gate/gate-locality';
import { GateRulesFile, parseGateRules } from './modules/network-restrictions/gate/gate-rules';
import { peerHeaderKey } from './modules/network-restrictions/gate/proxy-protocol';
import { directSessionRefusal, startGate, TunnelOptions } from './modules/network-restrictions/gate/gate-server';
import { AuthFailureTemplate, ProtocolVersions, SignInTiming } from './modules/network-restrictions/gate/gate-scram';
import { GateTlsState, parseGateTls } from './modules/network-restrictions/gate/gate-tls';

const env = process.env;
const rulesPath = env.PG_GATE_RULES_FILE || '/etc/pgbouncer/gate-rules.json';
const tlsPath = env.PG_GATE_TLS_FILE || join(dirname(rulesPath), 'gate-tls.json');
const statusPath = env.PG_GATE_STATUS_FILE || join(dirname(rulesPath), 'gate-status.json');
const [upHost, upPort] = (env.PG_GATE_UPSTREAM || '127.0.0.1:6432').split(':');
const upstreamSocket = env.PG_GATE_UPSTREAM_SOCKET || undefined;
const addressRules = (env.PG_GATE_POOLED_ADDRESS_RULES || 'enforce').toLowerCase();
if (addressRules !== 'enforce' && addressRules !== 'report') {
  process.stdout.write(`pg-gate: PG_GATE_POOLED_ADDRESS_RULES must be enforce or report, not ${JSON.stringify(addressRules)}; not starting\n`);
  process.exit(1);
}
const log = (line: string) => process.stdout.write(`${new Date().toISOString()} ${line}\n`);
const intEnv = (name: string, fallback: number, min = 1, max = Number.MAX_SAFE_INTEGER) => {
  const n = parseInt(env[name] || '', 10);
  return Number.isFinite(n) && n > 0 ? Math.min(max, Math.max(min, n)) : fallback;
};
const deny = new DenyList({
  roles: [...(env.PG_GATE_DENY_ROLES || '').split(','), env.POSTGRES_USER],
  databases: [...(env.PG_GATE_DENY_DATABASES || '').split(','), env.POSTGRES_DB],
});

let rules: GateRulesFile | null = null;
let rulesMtime = 0;
function reloadRules() {
  try {
    const st = statSync(rulesPath);
    if (st.mtimeMs === rulesMtime) return;
    const parsed = parseGateRules(readFileSync(rulesPath, 'utf8'));
    if (!parsed) return log(`pg-gate: ${rulesPath} is not a valid rules file; keeping the previous rules`);
    rules = parsed;
    rulesMtime = st.mtimeMs;
    log(`pg-gate: rules loaded (${Object.keys(parsed.databases).length} restricted database(s))`);
  } catch (err: any) {
    if (!rules) log(`pg-gate: no rules yet (${err?.code ?? err?.message}); refusing connections until they exist`);
  }
}

// Per-project certificates. Missing file: only the shared certificate (and the direct listener refuses all).
// A damaged file, or one with a certificate that does not load, keeps the previous state.
let tlsState: GateTlsState | null = null;
let tlsMtime = 0;
let tlsMissingLogged = false;
function reloadTls() {
  try {
    const st = statSync(tlsPath);
    if (st.mtimeMs === tlsMtime) return;
    tlsMtime = st.mtimeMs;
    // One bad host is skipped (and named, never with its key); the others load.
    const onSkip = (host: string, reason: string) => log(`pg-gate: ${host} skipped (${reason})`);
    const parsed = parseGateTls(readFileSync(tlsPath, 'utf8'), onSkip);
    if (!parsed) return log(`pg-gate: ${tlsPath} is not a valid certificate file; keeping the previous certificates`);
    tlsState = new GateTlsState(parsed, { previous: tlsState, deny, onSkip });
    tlsMissingLogged = false;
    log(`pg-gate: certificates loaded (${tlsState.size} project host(s), ${tlsState.built} new or changed)`);
  } catch (err: any) {
    if (err?.code === 'ENOENT') {
      if (!tlsMissingLogged) log(`pg-gate: no ${tlsPath}; serving the shared certificate only`);
      tlsMissingLogged = true;
      return;
    }
    // A certificate or key that does not load: never the key itself in the log.
    log(`pg-gate: ${tlsPath} could not be loaded (${err?.code ?? 'invalid certificate or key'}); keeping the previous certificates`);
  }
}

// After a reload, end the direct sessions that are no longer allowed (host gone, role removed, address refused).
const sessions = new DirectSessions();
function revalidateSessions() {
  if (!sessions.size) return;
  const ended = sessions.revalidate((s) => directSessionRefusal(s, tlsState, rules, deny));
  if (ended) log(`pg-gate: ended ${ended} direct session(s) no longer allowed`);
}

reloadRules();
reloadTls();
setInterval(() => {
  const before = [rules, tlsState];
  reloadRules();
  reloadTls();
  if (before[0] !== rules || before[1] !== tlsState) revalidateSessions();
}, 5000).unref();

const requireProxyHeader = env.PG_GATE_REQUIRE_PROXY !== 'false';
const proxyTrustedCidrs = (env.PG_GATE_PROXY_TRUSTED_CIDRS || '')
  .split(',')
  .map((c) => c.trim())
  .filter(Boolean)
  .map((c) => {
    const r = parseCidr(c);
    if (!r.ok) throw new Error(`PG_GATE_PROXY_TRUSTED_CIDRS: ${c} is not a range`);
    return r.cidr!;
  });
if (requireProxyHeader && !proxyTrustedCidrs.length) {
  // A PROXY header is never believed from an unknown peer, so requiring one would refuse every connection.
  log('pg-gate: PG_GATE_REQUIRE_PROXY=true needs PG_GATE_PROXY_TRUSTED_CIDRS (the balancer and node addresses); not starting');
  process.exit(1);
}
if (!proxyTrustedCidrs.length) log('pg-gate: no PG_GATE_PROXY_TRUSTED_CIDRS: PROXY headers are refused and client addresses are unknown');
const cert = readFileSync(env.PG_GATE_CERT || '/etc/pgbouncer/server.crt');
const key = readFileSync(env.PG_GATE_KEY || '/etc/pgbouncer/server.key');
// The secret every replica shares: the mock sign-in's salts and the signed headers between gates derive from it.
let mockSecret: Buffer;
let mockSecretFromKey = false;
if (env.PG_GATE_MOCK_SECRET) mockSecret = Buffer.from(env.PG_GATE_MOCK_SECRET, 'utf8');
else {
  mockSecret = createHash('sha256').update('pg-gate mock salt\0').update(key).digest();
  mockSecretFromKey = true;
}
const peerKey = peerHeaderKey(mockSecret);
if (addressRules === 'report') log('pg-gate: pooled address rules in REPORT mode: refusals by an address list are logged, not applied');

// The addresses public connections came from since the last status write (at most 32), and how they began: what an
// operator compares with PG_GATE_PROXY_TRUSTED_CIDRS before the balancer is switched to PROXY.
type PeerKind = 'none' | 'trusted' | 'untrusted' | 'signed';
let recentPeers = new Map<string, Record<PeerKind, number>>();
const observePeer = (address: string, kind: PeerKind) => {
  let e = recentPeers.get(address);
  if (!e) {
    if (recentPeers.size >= 32) return;
    e = { none: 0, trusted: 0, untrusted: 0, signed: 0 };
    recentPeers.set(address, e);
  }
  e[kind]++;
};

const servers = [
  startGate({
    listenPort: parseInt(env.PG_GATE_LISTEN_PORT || '6433', 10),
    upstreamHost: upHost,
    upstreamPort: parseInt(upPort || '6432', 10),
    cert,
    key,
    rules: () => rules,
    tls: () => tlsState,
    requireProxyHeader,
    proxyTrustedCidrs,
    deny,
    upstreamSocket,
    addressRules: addressRules as 'enforce' | 'report',
    observePeer,
    log,
  }),
];
servers[0].on('listening', () =>
  log(`pg-gate: listening on ${env.PG_GATE_LISTEN_PORT || '6433'} -> ${upstreamSocket ?? `${upHost}:${upPort || '6432'} (TLS)`}, address rules ${addressRules}`),
);

// The direct listener.
const directPort = parseInt(env.PG_GATE_DIRECT_LISTEN_PORT || '', 10);
let locality: LocalityCheck | null = null;
let limits: DirectLimits | null = null;
let peerFinder: { current(): string[]; stop(): void } | null = null;
const tunnelStats = { tunnels: 0, waiting: 0 };
let handshakes: HandshakeLimiter | null = null;
let peerPort = 0;
if (Number.isFinite(directPort) && directPort > 0) {
  const [dHost, dPort] = (env.PG_GATE_DIRECT_UPSTREAM || '').split(':');
  if (!dHost || !dPort) throw new Error('PG_GATE_DIRECT_UPSTREAM (host:port of PostgreSQL) is required with PG_GATE_DIRECT_LISTEN_PORT');
  const nodeCheck = (env.PG_GATE_DIRECT_NODE_CHECK || 'kubernetes').toLowerCase();
  if (nodeCheck === 'off') {
    locality = noLocalityCheck();
    log('pg-gate: direct node check is OFF (PG_GATE_DIRECT_NODE_CHECK=off); only for a single host');
  } else if (env.PG_GATE_NODE_NAME && env.PG_GATE_PG_NAMESPACE && env.PG_GATE_PG_SELECTOR) {
    locality = kubernetesLocalityCheck({
      nodeName: env.PG_GATE_NODE_NAME,
      fetchPods: inClusterPodFetcher(env.PG_GATE_PG_NAMESPACE, env.PG_GATE_PG_SELECTOR),
      log,
    });
  } else {
    locality = refusingLocalityCheck('the node check is not configured (PG_GATE_NODE_NAME, PG_GATE_PG_NAMESPACE, PG_GATE_PG_SELECTOR)');
    log('pg-gate: direct listener refuses new sessions: the node check is not configured');
  }
  limits = new DirectLimits({
    perProject: intEnv('PG_GATE_DIRECT_MAX_PER_PROJECT', DIRECT_DEFAULTS.perProject),
    perTeam: intEnv('PG_GATE_DIRECT_MAX_PER_TEAM', DIRECT_DEFAULTS.perTeam),
    total: intEnv('PG_GATE_DIRECT_MAX_TOTAL', DIRECT_DEFAULTS.total),
    pendingPerHost: intEnv('PG_GATE_DIRECT_MAX_PENDING_PER_HOST', DIRECT_DEFAULTS.pendingPerHost),
    pendingPerTeam: intEnv('PG_GATE_DIRECT_MAX_PENDING_PER_TEAM', DIRECT_DEFAULTS.pendingPerTeam),
    pending: intEnv('PG_GATE_DIRECT_MAX_PENDING', DIRECT_DEFAULTS.pending),
    pendingPerAddress: intEnv('PG_GATE_DIRECT_MAX_PENDING_PER_ADDRESS', DIRECT_DEFAULTS.pendingPerAddress),
    mock: intEnv('PG_GATE_DIRECT_MAX_MOCK', DIRECT_DEFAULTS.mock),
  });
  const authTimeoutMs = intEnv('PG_GATE_DIRECT_AUTH_TIMEOUT_MS', DIRECT_DEFAULTS.authTimeoutMs, 2_000, 15_000);
  // The mock sign-in's salts must be the same on every replica and after a restart, as a real role's salt is.
  if (mockSecretFromKey) log('pg-gate: no PG_GATE_MOCK_SECRET; mock salts derive from the shared server key and change when it is rotated');
  const scramIterations = intEnv('PG_GATE_SCRAM_ITERATIONS', 4096, 1, 1_000_000);
  const connectionCheckMs = env.PG_GATE_DIRECT_CONNECTION_CHECK_MS === '0' ? 0 : intEnv('PG_GATE_DIRECT_CONNECTION_CHECK_MS', DIRECT_DEFAULTS.connectionCheckMs, 1_000, 600_000);
  // Off PostgreSQL's node the direct port stays open and passes connections on to a gate on that node (its peer
  // port), so the balancer (externalTrafficPolicy Cluster) never meets a closed port.
  peerPort = parseInt(env.PG_GATE_DIRECT_PEER_PORT || '', 10);
  if (!(Number.isFinite(peerPort) && peerPort > 0)) peerPort = 0;
  let tunnel: TunnelOptions | undefined;
  if (peerPort && nodeCheck !== 'off') {
    const namespace = env.PG_GATE_POD_NAMESPACE || ownNamespace();
    const selfName = env.PG_GATE_POD_NAME;
    const primaryNode = (locality as any).primaryNode as (() => string | null) | undefined;
    if (namespace && selfName && primaryNode) {
      peerFinder = kubernetesPeers({
        selfName,
        primaryNode: () => primaryNode(),
        fetchPods: inClusterPodFetcher(namespace, env.PG_GATE_PEER_SELECTOR || 'app=api'),
        log,
      });
    } else {
      log('pg-gate: no peers can be found (PG_GATE_POD_NAME, the pod namespace and the node check are needed); off-node direct connections are closed');
    }
    tunnel = {
      peers: () => (peerFinder?.current() ?? []).map((host) => ({ host, port: peerPort })),
      max: intEnv('PG_GATE_DIRECT_MAX_TUNNELS', 256),
      clientFirstByteMs: intEnv('PG_GATE_DIRECT_TUNNEL_WAIT_MS', 2_000, 500, 10_000),
      maxWaiting: intEnv('PG_GATE_DIRECT_MAX_TUNNEL_WAITING', 1_024),
      stats: tunnelStats,
    };
  }
  const learned = { timing: new SignInTiming(), authFailure: new AuthFailureTemplate(), protocol: new ProtocolVersions() };
  const cancelKeys = new CancelKeyRegistry();
  // One limiter for the direct and the peer port together.
  handshakes = new HandshakeLimiter(
    intEnv('PG_GATE_DIRECT_MAX_HANDSHAKES', DIRECT_DEFAULTS.handshakes),
    intEnv('PG_GATE_DIRECT_HANDSHAKE_TIMEOUT_MS', DIRECT_DEFAULTS.handshakeTimeoutMs, 1_000, 10_000),
  );
  const directOptions = {
    limits,
    cancelKeys,
    sessions,
    allowNew: () => locality!.current(),
    authTimeoutMs,
    mockSecret,
    scramIterations,
    connectionCheckMs,
    learned,
    handshakes,
  };
  const direct = startGate({
    mode: 'direct',
    listen: false,
    listenPort: directPort,
    upstreamHost: dHost,
    upstreamPort: parseInt(dPort, 10),
    cert,
    key,
    rules: () => rules,
    tls: () => tlsState,
    requireProxyHeader,
    proxyTrustedCidrs,
    deny,
    direct: directOptions,
    tunnel,
    // A tunnel checks the balancer's header and signs the client's address for the peer port.
    peerHeaders: { key: peerKey },
    observePeer,
    log,
  });
  log(
    `pg-gate: direct listener ${directPort} -> ${dHost}:${dPort} (signed in: ${limits.caps.perProject}/project, ` +
      `${limits.caps.perTeam}/team, ${limits.caps.total} total; signing in: ${limits.caps.pendingPerHost}/host, ` +
      `${limits.caps.pendingPerTeam}/team, ${limits.caps.pending} total, ${limits.caps.pendingPerAddress}/address, ` +
      `${limits.caps.mock} mock; sign-in ${authTimeoutMs} ms; ${handshakes.max} handshakes, ${handshakes.timeoutMs} ms)`,
  );
  direct.on('listening', () => {
    log(`gate: listening on ${directPort}`);
    writeStatus();
  });
  direct.on('error', (err) => log(`gate: cannot listen on ${directPort}: ${err.message}`));
  direct.listen(directPort, '0.0.0.0');
  servers.push(direct);
  if (tunnel) {
    // The peer port: the same direct listener for connections another gate passed on. It never passes them on
    // again, and off PostgreSQL's node (a failover between two checks) it closes them before TLS.
    const peer = startGate({
      mode: 'direct',
      listenPort: peerPort,
      upstreamHost: dHost,
      upstreamPort: parseInt(dPort, 10),
      cert,
      key,
      rules: () => rules,
      tls: () => tlsState,
      requireProxyHeader,
      proxyTrustedCidrs,
      deny,
      direct: { ...directOptions, notLocal: 'close' },
      // Only another gate's signed header is believed here (the peer port has no Service; the balancer never reaches it).
      peerHeaders: { key: peerKey, accept: true },
      log,
    });
    peer.on('listening', () => log(`gate: peer port listening on ${peerPort}`));
    servers.push(peer);
  }
}

// gate-status.json: what the API reads to raise an alert when direct sessions are refused.
let statusFailLogged = false;
function writeStatus() {
  const l = locality?.describe();
  const current = locality?.current();
  const status = {
    version: 1,
    updatedAt: new Date().toISOString(),
    certificates: tlsState?.size ?? 0,
    // What the API needs before it may tell customers that address lists are applied (network-restrictions view()).
    proxy: { required: requireProxyHeader, trustedRanges: proxyTrustedCidrs.length },
    pooled: { listening: servers[0]?.listening === true, addressRules, upstream: upstreamSocket ? 'socket' : 'tls' },
    // Since the previous write: sending address -> connections without a header / trusted / untrusted / signed.
    recentPeers: Object.fromEntries(recentPeers),
    direct: locality
      ? {
          configured: true,
          listening: servers[1]?.listening === true,
          peerPort: peerPort || null,
          peers: peerFinder ? peerFinder.current().length : null,
          tunnels: tunnelStats.tunnels,
          tunnelsWaiting: tunnelStats.waiting,
          handshakes: handshakes?.open ?? 0,
          acceptingNew: current?.ok === true,
          reason: current && !current.ok ? current.reason : null,
          nodeCheck: l?.mode,
          sameNode: l?.sameNode ?? null,
          active: limits?.active ?? 0,
          signingIn: limits?.pending ?? 0,
          mockSigningIn: limits?.mocks ?? 0,
          maxPerProject: limits?.perProject,
          maxTotal: limits?.total,
        }
      : { configured: false, listening: false },
  };
  recentPeers = new Map();
  try {
    const tmp = `${statusPath}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(status) + '\n');
    renameSync(tmp, statusPath);
  } catch (err: any) {
    if (!statusFailLogged) log(`pg-gate: cannot write ${statusPath} (${err?.code ?? err?.message}); the API will not see the gate's state`);
    statusFailLogged = true;
  }
}
writeStatus();
setInterval(writeStatus, 30_000).unref();

process.on('SIGTERM', () => {
  locality?.stop();
  peerFinder?.stop();
  let open = servers.length;
  const drained = () => --open === 0 && process.exit(0);
  for (const s of servers) {
    if (s.listening) s.close(drained);
    else {
      // Not listening (it failed to bind): wait for its open sessions to end.
      const wait = () => s.getConnections((_e, n) => (n ? setTimeout(wait, 500) : drained()));
      wait();
    }
  }
});
