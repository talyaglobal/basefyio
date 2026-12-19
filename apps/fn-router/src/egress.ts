/**
 * fn-egress: the only door from a function sandbox to the outside (plan 3.1, Stage 2).
 *
 * An HTTP forward proxy: `CONNECT host:443` for https and WebSocket over TLS, absolute-form requests for plain
 * http (Upgrade passed through, so `ws://` works too). Every request must carry a per-project egress token in
 * `Proxy-Authorization` (Basic, password = token, minted by platform-api). The proxy then:
 *   - allows ports 80 and 443 by host pattern, and (Stage 17) the TCP ports of SAFE_TCP_PORTS only by an exact
 *     `host:port` grant and only through CONNECT; mail ports never;
 *   - checks the host against the project's allow-list from the token (`*` = any public host on 80 and 443);
 *   - resolves the name itself and refuses unless every address is public (shared rules, public-address.ts);
 *   - connects to the address it checked, never to the name again (no DNS-rebinding window);
 *   - caps concurrent connections per project, and logs host names only (never paths, headers or bodies).
 * Build tokens (`b: true`) reach the package registries only.
 *
 * The platform route (M2): a function reaches its own project's API (`BASEFYIO_URL`) without a tunnel through the
 * cluster's public load balancer, which stays on the deny list (a tunnel there could carry any Host header to the
 * ingress). The bundle's shim sends `fetch` calls for the platform's own origin as plain `http://` requests for the
 * alias PLATFORM_ALIAS; the proxy sees the whole request, forces the platform host name, drops forwarding headers the
 * function could forge, refuses internal paths, and sends it to the API inside the cluster
 * (FN_EGRESS_PLATFORM_UPSTREAM). Without that setting the alias is an `.internal` name and is refused like any other.
 *
 * The database route (Stage 17): `CONNECT basefyio-db.internal:6432` reaches the platform's pooler inside the cluster
 * (FN_EGRESS_DB_UPSTREAM) for a project whose token carries a database grant (`d`). The proxy reads the Postgres
 * startup message itself and refuses it unless user and database are exactly the grant's (the project's functions
 * role and its own database), so a tunnel never reaches another project's database whatever credentials it holds.
 * The function speaks plain Postgres to the proxy (the same hop that carries its egress token); the proxy speaks TLS
 * to the pooler and refuses to go on without it.
 *
 * TCP tunnels and database tunnels have their own per-project caps, a byte cap per tunnel and per project and hour,
 * and a close line with the byte counts.
 *
 * It holds no platform secret: only the key that verifies egress tokens.
 */
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import { lookup } from 'node:dns/promises';
import type { Duplex } from 'node:stream';
import { hostAllowed, hostPortAllowed, MAIL_PORTS, SAFE_TCP_PORTS, verifyEgressToken, type EgressGrant } from './fn-wire.ts';
import { isPlausiblePublicHostname, isPublicAddress } from './public-address.ts';

export interface EgressOptions {
  key: string;
  /** Registries a build may reach. */
  buildHosts?: string[];
  maxConnectionsPerProject?: number;
  idleTimeoutMs?: number;
  /** Test only: addresses treated as public (local upstreams in tests). Never set in production. */
  testPublicAddresses?: string[];
  /**
   * Ranges never reached, on top of the built-in public-address rules (M2): the cluster's own public node and load
   * balancer addresses go here (FN_EGRESS_DENY_CIDRS), so a function cannot hairpin into the platform's ingress.
   */
  denyCidrs?: string[];
  /** Ports a function may reach by host pattern; 80 and 443 unless a test says otherwise. */
  allowedPorts?: number[];
  /** Ports reachable by an exact `host:port` grant through CONNECT (Stage 17); default SAFE_TCP_PORTS. Never a mail port. */
  tcpPorts?: number[];
  /** Open TCP tunnels (host:port grants) per project; default 16. */
  maxTcpConnectionsPerProject?: number;
  /** Bytes one TCP or database tunnel may carry, both directions together; default 1 GiB. */
  tcpMaxBytesPerConnection?: number;
  /** Bytes a project's TCP and database tunnels may carry per hour on this proxy; default 4 GiB. */
  tcpBytesPerHour?: number;
  /**
   * The database route (Stage 17): the pooler inside the cluster (host, port), the CA that signs its certificate
   * (none = TLS without verification of the in-cluster pooler), the name checked against it. Unset = no route.
   */
  db?: { host: string; port: number; ca?: string | Buffer; servername?: string; maxConnectionsPerProject?: number };
  log?: (line: Record<string, unknown>) => void;
  resolve?: (host: string) => Promise<string[]>;
  /**
   * The platform route (M2): `host` is the platform API's public host name (the Host header the API is given),
   * `upstream` the API inside the cluster (http://api.basefyio-app.svc:4000). Unset = no platform route.
   */
  platform?: { host: string; upstream: string };
}

/** The name the bundle's shim gives the platform API (never resolvable: `.internal` is refused for every other use). */
export const PLATFORM_ALIAS = 'basefyio-platform.internal';
/** The name of the project's own database in BASEFYIO_DB_URL (Stage 17); reached through CONNECT only. */
export const DB_ALIAS = 'basefyio-db.internal';
const DB_PORTS = new Set([5432, 6432]);
/** Paths of the API a function never reaches through the platform route (signed internal routes, metrics). */
const PLATFORM_DENY_PATH = /^\/(?:internal|metrics)(?:\/|$)/i;

/**
 * Whether a path of the platform route reaches an internal API route. The path is checked the way the API will route
 * it: percent-escapes decoded, repeated slashes collapsed, then the API's own prefixes removed (`/api`, and the
 * project scope `/p/<projectId>` that rewriteSupabasePaths turns into `/api/...`), in any order and repetition; what
 * is left must not start with `internal` or `metrics`. An encoded separator, a dot segment or a NUL is refused.
 * A REST table that happens to be called `metrics` (`/rest/v1/metrics`) is not affected.
 */
export function platformPathDenied(pathname: string): boolean {
  if (/%2f|%5c|%00|\\/i.test(pathname)) return true;
  let p: string;
  try {
    p = decodeURIComponent(pathname);
  } catch {
    return true;
  }
  if (p.includes('\0') || /(?:^|\/)\.{1,2}(?:\/|$)/.test(p)) return true;
  p = p.replace(/\/{2,}/g, '/');
  for (let i = 0; i < 8; i++) {
    const next = p.replace(/^\/api(?=\/|$)/i, '').replace(/^\/p\/[^/]+(?=\/|$)/i, '');
    if (next === p) break;
    p = next;
  }
  return PLATFORM_DENY_PATH.test(p || '/');
}

/** Request headers a function may not pass to the platform API: forwarding claims and proxy controls. */
const PLATFORM_DROP = /^(?:x-forwarded-.*|forwarded|x-real-ip|true-client-ip|cf-connecting-ip|x-client-ip|x-bf-.*|proxy-.*|connection|keep-alive|te|trailer|upgrade|host)$/i;

export const DEFAULT_BUILD_HOSTS = ['registry.npmjs.org', 'jsr.io', 'deno.land', 'esm.sh'];

/** Always denied, whatever FN_EGRESS_DENY_CIDRS adds: private, loopback, link-local, CGNAT, this-network, ULA. */
export const DEFAULT_DENY_CIDRS = [
  '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12', '192.168.0.0/16',
  '::/128', '::1/128', 'fc00::/7', 'fe80::/10',
];

/** A block list of CIDRs (IPv4 or IPv6). Throws on a malformed entry, so a typo stops the proxy at start. */
export function blockList(cidrs: string[]): net.BlockList {
  const list = new net.BlockList();
  for (const raw of cidrs) {
    const c = raw.trim();
    if (!c) continue;
    const [addr, len] = c.split('/');
    const type = net.isIPv4(addr) ? 'ipv4' : net.isIPv6(addr) ? 'ipv6' : null;
    const prefix = len === undefined ? (type === 'ipv4' ? 32 : 128) : Number(len);
    if (!type || !Number.isInteger(prefix) || prefix < 0 || prefix > (type === 'ipv4' ? 32 : 128)) throw new Error(`invalid CIDR in the deny list: ${c}`);
    list.addSubnet(addr, prefix, type);
  }
  return list;
}

function inList(list: net.BlockList, a: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(a);
  if (mapped) return list.check(mapped[1], 'ipv4');
  if (net.isIPv4(a)) return list.check(a, 'ipv4');
  if (net.isIPv6(a)) return list.check(a, 'ipv6');
  return true;
}

/** An upstream answer's headers without its hop-by-hop ones (the proxy's own `Connection` decides, e.g. while draining). */
function responseHeaders(h: http.IncomingHttpHeaders): http.OutgoingHttpHeaders {
  const out: http.OutgoingHttpHeaders = {};
  for (const [k, v] of Object.entries(h)) if (v !== undefined && !/^(connection|keep-alive|proxy-connection|te|trailer|upgrade)$/i.test(k)) out[k] = v;
  return out;
}

/** A refusal names the project when the token was valid, so the host log can attribute it (Stage 19). */
type Decision = { ok: true; address: string; port: number; grant: EgressGrant; tcp: boolean } | { ok: false; status: number; reason: string; project?: string };

/** A cap or timeout of the options: the default when absent; NaN, infinite, zero or negative stops the proxy (fail closed). */
function capOf(v: number | undefined, def: number, name: string): number {
  if (v === undefined) return def;
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) throw new Error(`egress setting ${name} must be a positive number (got ${String(v)})`);
  return v;
}

export function createEgressProxy(opts: EgressOptions): http.Server {
  const buildHosts = opts.buildHosts ?? DEFAULT_BUILD_HOSTS;
  const maxConns = capOf(opts.maxConnectionsPerProject, 64, 'maxConnectionsPerProject');
  const idle = capOf(opts.idleTimeoutMs, 5 * 60_000, 'idleTimeoutMs');
  const testPublic = new Set(opts.testPublicAddresses ?? []);
  const log = opts.log ?? ((line) => process.stdout.write(JSON.stringify(line) + '\n'));
  const resolve =
    opts.resolve ??
    (async (host: string) => (await lookup(host, { all: true, verbatim: true })).map((a) => a.address));
  const open = new Map<string, number>();
  const openTcp = new Map<string, number>();
  const openDb = new Map<string, number>();
  const ALLOWED_PORTS = new Set(opts.allowedPorts ?? [80, 443]);
  const TCP_PORTS = new Set(opts.tcpPorts ?? SAFE_TCP_PORTS);
  for (const p of [...ALLOWED_PORTS, ...TCP_PORTS]) {
    if (MAIL_PORTS.includes(p)) throw new Error(`port ${p} is a mail port and is never reachable from a function`);
    if (!Number.isInteger(p) || p < 1 || p > 65535) throw new Error(`invalid port in the egress settings: ${p}`);
  }
  for (const p of ALLOWED_PORTS) TCP_PORTS.delete(p);
  const maxTcp = capOf(opts.maxTcpConnectionsPerProject, 16, 'maxTcpConnectionsPerProject');
  const maxDb = capOf(opts.db?.maxConnectionsPerProject, 5, 'db.maxConnectionsPerProject');
  const maxTunnelBytes = capOf(opts.tcpMaxBytesPerConnection, 1024 ** 3, 'tcpMaxBytesPerConnection');
  const bytesPerHour = capOf(opts.tcpBytesPerHour, 4 * 1024 ** 3, 'tcpBytesPerHour');
  /** Bytes per project in the current hour (TCP and database tunnels). */
  const hourly = new Map<string, { hour: number; bytes: number }>();
  const hourNow = () => Math.floor(Date.now() / 3_600_000);
  const hourlyUsed = (project: string) => {
    const h = hourly.get(project);
    return h && h.hour === hourNow() ? h.bytes : 0;
  };
  const addHourly = (project: string, n: number) => {
    const hour = hourNow();
    const h = hourly.get(project);
    if (!h || h.hour !== hour) hourly.set(project, { hour, bytes: n });
    else h.bytes += n;
    if (hourly.size > 10_000) for (const [k, v] of hourly) if (v.hour !== hour) hourly.delete(k);
  };

  let platformUpstream: URL | null = null;
  if (opts.platform?.upstream) {
    platformUpstream = new URL(opts.platform.upstream);
    if (platformUpstream.protocol !== 'http:' && platformUpstream.protocol !== 'https:') throw new Error('FN_EGRESS_PLATFORM_UPSTREAM must be an http(s) URL');
    if (!opts.platform.host || !/^[a-z0-9.-]{1,253}$/i.test(opts.platform.host)) throw new Error('FN_EGRESS_PLATFORM_HOST must be a host name');
  }

  /** One request over the platform route (M2). The grant must be a function's (never a build's). */
  function platformRequest(req: http.IncomingMessage, res: http.ServerResponse, target: URL) {
    const grant = grantOf(req.headers['proxy-authorization']);
    const deny = (status: number, reason: string) => {
      log({ ts: new Date().toISOString(), project: grant?.p ?? null, kind: 'platform', host: PLATFORM_ALIAS, decision: 'deny', reason });
      const headers: Record<string, string> = { 'content-type': 'text/plain' };
      if (status === 407) headers['proxy-authenticate'] = 'Basic realm="basefyio-egress"';
      res.writeHead(status, headers).end(reason);
    };
    if (!grant) return deny(407, 'no valid egress token');
    if (grant.b) return deny(403, 'builds do not reach the platform API');
    if (!platformUpstream || !opts.platform) return deny(403, 'host name is not public');
    if (target.port && target.port !== '80') return deny(403, 'the platform route takes port 80 only');
    // One canonical path (dot segments are resolved by the URL parser already): repeated slashes collapsed, and no
    // encoded separators, so an internal route cannot be spelled past the check (also behind /api or /p/<project>).
    const path = target.pathname.replace(/\/{2,}/g, '/');
    if (platformPathDenied(target.pathname)) return deny(404, 'not reachable from a function');
    const release = track(grant.p);
    if (!release) {
      res.writeHead(429, { 'content-type': 'text/plain' }).end('too many open connections for this project');
      return;
    }
    log({ ts: new Date().toISOString(), project: grant.p, kind: 'platform', host: opts.platform.host, decision: 'allow' });
    const headers: Record<string, string | string[]> = {};
    for (const [k, v] of Object.entries(req.headers)) if (v !== undefined && !PLATFORM_DROP.test(k)) headers[k] = v;
    headers.host = opts.platform.host;
    headers['x-forwarded-host'] = opts.platform.host;
    headers['x-forwarded-proto'] = 'https';
    // The sandbox's own address, set here and never taken from the function: the API's limits and logs count it.
    headers['x-forwarded-for'] = String(req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
    const base = platformUpstream.pathname.replace(/\/+$/, '');
    const mod = platformUpstream.protocol === 'https:' ? https : http;
    const upstream = mod.request({
      host: platformUpstream.hostname,
      port: platformUpstream.port || (platformUpstream.protocol === 'https:' ? 443 : 80),
      method: req.method,
      path: `${base}${path}${target.search}`,
      headers,
      setHost: false,
      timeout: idle,
      ...(platformUpstream.protocol === 'https:' ? { servername: opts.platform.host } : {}),
    });
    upstream.on('response', (up) => {
      res.writeHead(up.statusCode ?? 502, responseHeaders(up.headers));
      up.pipe(res);
    });
    upstream.on('timeout', () => upstream.destroy(new Error('idle timeout')));
    upstream.on('error', () => {
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain' }).end('the platform API could not be reached');
      else res.destroy();
    });
    res.on('close', () => {
      release();
      upstream.destroy();
    });
    req.pipe(upstream);
  }

  const defaults = blockList(DEFAULT_DENY_CIDRS);
  const extra = blockList(opts.denyCidrs ?? []);
  const publicAddress = (a: string) => !inList(extra, a) && (testPublic.has(a) || (isPublicAddress(a) && !inList(defaults, a)));

  function grantOf(header: string | undefined): EgressGrant | null {
    if (!header || !/^basic /i.test(header)) return null;
    let decoded: string;
    try {
      decoded = Buffer.from(header.slice(6).trim(), 'base64').toString('utf8');
    } catch {
      return null;
    }
    const colon = decoded.indexOf(':');
    if (colon < 0) return null;
    return verifyEgressToken(opts.key, decoded.slice(colon + 1));
  }

  async function decide(authHeader: string | undefined, rawHost: string, port: number, via: 'http' | 'connect' = 'http'): Promise<Decision> {
    const grant = grantOf(authHeader);
    if (!grant) return { ok: false, status: 407, reason: 'no valid egress token' };
    const d = await decideFor(grant, rawHost, port, via);
    return d.ok ? d : { ...d, project: grant.p };
  }

  async function decideFor(grant: EgressGrant, rawHost: string, port: number, via: 'http' | 'connect'): Promise<Decision> {
    const host = rawHost.toLowerCase().replace(/^\[|\]$/g, '');
    if (host === PLATFORM_ALIAS) return { ok: false, status: 403, reason: 'the platform API is reached with plain requests over the platform route, never a tunnel' };
    if (host === DB_ALIAS) return { ok: false, status: 403, reason: 'the project database is reached with CONNECT only' };
    if (MAIL_PORTS.includes(port)) return { ok: false, status: 403, reason: `port ${port} is a mail port: never reachable from a function (send mail through an HTTPS mail API)` };
    // Stage 17: another TCP port only by an exact host:port grant, only as a tunnel, never for a build.
    const tcp = !ALLOWED_PORTS.has(port);
    if (tcp) {
      if (!TCP_PORTS.has(port) || via !== 'connect' || grant.b) return { ok: false, status: 403, reason: `port ${port} is not allowed (80 and 443, or an exact host:port grant on ${[...TCP_PORTS].sort((a, b) => a - b).join(', ')})` };
      if (!hostPortAllowed(host, port, grant.h)) return { ok: false, status: 403, reason: `${net.isIP(host) === 6 ? `[${host}]` : host}:${port} is not granted (grant the exact host:port)` };
    }
    if (net.isIP(host)) {
      if (!publicAddress(host)) return { ok: false, status: 403, reason: `${host} is not a public address` };
      if (tcp) return { ok: true, address: host, port, grant, tcp };
      // A build grant reaches the registry names only, never a bare address (LOW-1).
      if (grant.b ? !hostAllowed(host, buildHosts) : !hostAllowed(host, grant.h)) return { ok: false, status: 403, reason: `${host} is not on this project's egress allow-list (add it under Functions > Network access)` };
      return { ok: true, address: host, port, grant, tcp };
    }
    if (!isPlausiblePublicHostname(host) && !testPublic.size) return { ok: false, status: 403, reason: `${host} is not a public host name` };
    const allowed = tcp || (grant.b ? hostAllowed(host, buildHosts) : hostAllowed(host, grant.h));
    if (!allowed) return { ok: false, status: 403, reason: `${host} is not on this project's egress allow-list (add it under Functions > Network access)` };
    let addresses: string[];
    try {
      addresses = await resolve(host);
    } catch {
      return { ok: false, status: 502, reason: `${host} could not be resolved` };
    }
    if (!addresses.length) return { ok: false, status: 502, reason: `${host} could not be resolved` };
    if (addresses.some((a) => !publicAddress(a))) return { ok: false, status: 403, reason: `${host} resolves to a non-public address` };
    return { ok: true, address: addresses[0], port, grant, tcp };
  }

  /** One more open connection of a project against a cap; null when the cap is reached. */
  function counted(map: Map<string, number>, cap: number, project: string): (() => void) | null {
    const n = map.get(project) ?? 0;
    if (n >= cap) return null;
    map.set(project, n + 1);
    let done = false;
    return () => {
      if (done) return;
      done = true;
      const left = (map.get(project) ?? 1) - 1;
      if (left <= 0) map.delete(project);
      else map.set(project, left);
    };
  }

  function track(project: string): (() => void) | null {
    return counted(open, maxConns, project);
  }

  /** The overall cap and the TCP (or database) cap together. */
  function trackTunnel(project: string, kind: 'tcp' | 'db'): { release: () => void } | { status: number; reason: string } {
    if (hourlyUsed(project) >= bytesPerHour) return { status: 429, reason: 'this project has used its TCP bytes for this hour' };
    const all = track(project);
    if (!all) return { status: 429, reason: 'too many open connections for this project' };
    const one = kind === 'tcp' ? counted(openTcp, maxTcp, project) : counted(openDb, maxDb, project);
    if (!one) {
      all();
      return { status: 429, reason: kind === 'tcp' ? 'too many open TCP connections for this project' : 'too many open database connections for this project' };
    }
    return {
      release: () => {
        one();
        all();
      },
    };
  }

  /**
   * Pipes a TCP or database tunnel both ways with the byte caps; one close line with the counts (never contents).
   */
  function pipeCounted(a: Duplex, b: Duplex, project: string, kind: 'tcp' | 'db', host: string, port: number, release: () => void) {
    const started = Date.now();
    let up = 0;
    let down = 0;
    let closed = false;
    let cut: string | undefined;
    const check = (n: number) => {
      addHourly(project, n);
      if (up + down > maxTunnelBytes) cut = 'connection byte cap';
      else if (hourlyUsed(project) > bytesPerHour) cut = 'hourly byte cap';
      if (cut) {
        a.destroy();
        b.destroy();
      }
    };
    a.on('data', (c: Buffer) => {
      up += c.length;
      check(c.length);
    });
    b.on('data', (c: Buffer) => {
      down += c.length;
      check(c.length);
    });
    const close = () => {
      if (closed) return;
      closed = true;
      release();
      a.destroy();
      b.destroy();
      log({ ts: new Date().toISOString(), project, kind: `${kind}_close`, host, port, bytesUp: up, bytesDown: down, ms: Date.now() - started, ...(cut ? { cut } : {}) });
    };
    a.on('close', close);
    b.on('close', close);
    a.on('error', () => undefined);
    b.on('error', () => undefined);
    a.pipe(b);
    b.pipe(a);
  }

  function refuseSocket(socket: Duplex, status: number, reason: string) {
    const text = `${status === 407 ? 'Proxy Authentication Required' : status === 403 ? 'Forbidden' : 'Bad Gateway'}`;
    const extra = status === 407 ? 'Proxy-Authenticate: Basic realm="basefyio-egress"\r\n' : '';
    socket.end(`HTTP/1.1 ${status} ${text}\r\n${extra}Content-Type: text/plain\r\nContent-Length: ${Buffer.byteLength(reason)}\r\nConnection: close\r\n\r\n${reason}`);
  }

  function splitHostPort(authority: string, defaultPort: number): { host: string; port: number } | null {
    const m = /^(\[[^\]]+\]|[^:]+)(?::(\d{1,5}))?$/.exec(authority);
    if (!m) return null;
    return { host: m[1], port: m[2] ? Number(m[2]) : defaultPort };
  }

  const server = http.createServer(async (req, res) => {
    // Plain http, absolute form: GET http://host/path
    let target: URL;
    try {
      target = new URL(req.url ?? '');
    } catch {
      res.writeHead(400, { 'content-type': 'text/plain' }).end('absolute-form request required');
      return;
    }
    if (target.protocol !== 'http:') {
      res.writeHead(400, { 'content-type': 'text/plain' }).end('use CONNECT for https');
      return;
    }
    if (target.hostname.toLowerCase() === PLATFORM_ALIAS) return platformRequest(req, res, target);
    const port = target.port ? Number(target.port) : 80;
    const d = await decide(req.headers['proxy-authorization'], target.hostname, port);
    log({ ts: new Date().toISOString(), project: d.ok ? d.grant.p : (d.project ?? null), kind: 'http', host: target.hostname, port, decision: d.ok ? 'allow' : 'deny', reason: d.ok ? undefined : d.reason });
    if (!d.ok) {
      const headers: Record<string, string> = { 'content-type': 'text/plain' };
      if (d.status === 407) headers['proxy-authenticate'] = 'Basic realm="basefyio-egress"';
      res.writeHead(d.status, headers).end(d.reason);
      return;
    }
    const release = track(d.grant.p);
    if (!release) {
      res.writeHead(429, { 'content-type': 'text/plain' }).end('too many open connections for this project');
      return;
    }
    const headers = { ...req.headers };
    for (const h of ['proxy-authorization', 'proxy-connection', 'connection', 'keep-alive', 'te', 'trailer', 'upgrade']) delete headers[h];
    headers.host = target.host;
    const upstream = http.request({
      host: d.address,
      port: d.port,
      method: req.method,
      path: `${target.pathname}${target.search}`,
      headers,
      setHost: false,
      timeout: idle,
    });
    upstream.on('response', (up) => {
      res.writeHead(up.statusCode ?? 502, responseHeaders(up.headers));
      up.pipe(res);
    });
    upstream.on('timeout', () => upstream.destroy(new Error('idle timeout')));
    upstream.on('error', () => {
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain' }).end('upstream connection failed');
      else res.destroy();
    });
    res.on('close', () => {
      release();
      upstream.destroy();
    });
    req.pipe(upstream);
  });

  // https and wss: CONNECT host:port; TCP grants and the database route (Stage 17) too.
  server.on('connect', async (req: http.IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on('error', () => undefined);
    const hp = splitHostPort(req.url ?? '', 443);
    if (!hp) return refuseSocket(socket, 400 as number, 'bad CONNECT target');
    if (hp.host.toLowerCase() === DB_ALIAS) return dbTunnel(req, socket, head, hp.port);
    const d = await decide(req.headers['proxy-authorization'], hp.host, hp.port, 'connect');
    log({ ts: new Date().toISOString(), project: d.ok ? d.grant.p : (d.project ?? null), kind: d.ok && d.tcp ? 'tcp' : 'connect', host: hp.host, port: hp.port, decision: d.ok ? 'allow' : 'deny', reason: d.ok ? undefined : d.reason });
    if (!d.ok) return refuseSocket(socket, d.status, d.reason);
    let release: () => void;
    if (d.tcp) {
      const t = trackTunnel(d.grant.p, 'tcp');
      if ('status' in t) return refuseSocket(socket, t.status, t.reason);
      release = t.release;
    } else {
      const r = track(d.grant.p);
      if (!r) return refuseSocket(socket, 429, 'too many open connections for this project');
      release = r;
    }
    const upstream = net.connect({ host: d.address, port: d.port });
    upstream.setTimeout(idle, () => upstream.destroy());
    upstream.on('connect', () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head?.length) upstream.write(head);
      if (d.tcp) return pipeCounted(socket, upstream, d.grant.p, 'tcp', hp.host.toLowerCase(), hp.port, release);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    upstream.on('error', () => refuseSocket(socket, 502, 'upstream connection failed'));
    const close = () => {
      release();
      upstream.destroy();
      socket.destroy();
    };
    upstream.on('close', close);
    socket.on('close', close);
  });

  /**
   * The database route (Stage 17). The tunnel opens at once; the proxy then reads the Postgres startup itself: an
   * SSL or GSS request gets "N" (the hop to the proxy stays inside the sandbox network; TLS starts at the proxy), a
   * cancel request is passed on, and a startup message must name exactly the grant's role and database with no
   * other connection settings than the harmless ones. Only then does the proxy open TLS to the pooler and pipe.
   */
  function dbTunnel(req: http.IncomingMessage, socket: Duplex, head: Buffer, port: number) {
    const grant = grantOf(req.headers['proxy-authorization']);
    const deny = (status: number, reason: string) => {
      log({ ts: new Date().toISOString(), project: grant?.p ?? null, kind: 'db', host: DB_ALIAS, port, decision: 'deny', reason });
      refuseSocket(socket, status, reason);
    };
    if (!grant) return deny(407, 'no valid egress token');
    if (grant.b) return deny(403, 'builds do not reach a database');
    if (!opts.db) return deny(403, 'there is no database route on this server');
    if (!grant.d) return deny(403, 'the database path is off for this project');
    if (!DB_PORTS.has(port)) return deny(403, 'the database route takes port 6432 (or 5432) only');
    const t = trackTunnel(grant.p, 'db');
    if ('status' in t) return deny(t.status, t.reason);
    log({ ts: new Date().toISOString(), project: grant.p, kind: 'db', host: DB_ALIAS, port, decision: 'allow' });
    const db = opts.db;
    const want = grant.d;
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    let buf: Buffer = head?.length ? Buffer.from(head) : Buffer.alloc(0);
    let negotiations = 0;
    let done = false;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      t.release();
    };
    const fail = (message: string) => {
      if (done) return;
      done = true;
      log({ ts: new Date().toISOString(), project: grant.p, kind: 'db_refused', host: DB_ALIAS, port, reason: message });
      socket.removeListener('data', onData);
      socket.end(pgError(message));
      release();
    };
    const startupTimer = setTimeout(() => fail('the connection did not start in time'), 10_000);
    socket.on('close', () => {
      clearTimeout(startupTimer);
      if (!done) release();
    });
    const onData = (chunk: Buffer) => {
      if (done) return;
      buf = Buffer.concat([buf, chunk]);
      for (;;) {
        if (buf.length < 8) return;
        const len = buf.readInt32BE(0);
        if (len < 8 || len > 10_000) return fail('invalid startup message');
        if (buf.length < len) return;
        const msg = buf.subarray(0, len);
        buf = buf.subarray(len);
        const code = msg.readInt32BE(4);
        if (code === PG_SSL_REQUEST || code === PG_GSS_REQUEST) {
          if (len !== 8 || ++negotiations > 2) return fail('invalid startup message');
          socket.write('N');
          continue;
        }
        if (code === PG_CANCEL_REQUEST && len === 16) {
          done = true;
          clearTimeout(startupTimer);
          socket.removeListener('data', onData);
          return upstreamTls(Buffer.from(msg), true);
        }
        const params = parseStartup(msg);
        if (!params) return fail('unsupported protocol version or malformed startup message');
        const problem = startupProblem(params, want);
        if (problem) return fail(problem);
        done = true;
        clearTimeout(startupTimer);
        socket.removeListener('data', onData);
        return upstreamTls(Buffer.concat([serializeStartup(params), buf]), false);
      }
    };
    socket.on('data', onData);
    if (buf.length) setImmediate(() => onData(Buffer.alloc(0)));

    function upstreamTls(first: Buffer, cancel: boolean) {
      const raw = net.connect({ host: db.host, port: db.port });
      raw.setTimeout(idle, () => raw.destroy());
      let answered = false;
      const bail = (message: string) => {
        raw.destroy();
        if (!socket.destroyed) socket.end(cancel ? undefined : pgError(message));
        release();
      };
      raw.on('error', () => bail('the database pooler could not be reached'));
      raw.on('connect', () => raw.write(sslRequest()));
      raw.once('data', (b: Buffer) => {
        answered = true;
        if (b[0] !== 0x53 /* S */ || b.length !== 1) return bail('the database pooler did not accept TLS; the connection was not made');
        const secure = tls.connect({
          socket: raw,
          servername: db.servername || (net.isIP(db.host) ? undefined : db.host),
          ca: db.ca,
          rejectUnauthorized: !!db.ca,
        });
        secure.on('error', () => bail('TLS to the database pooler failed'));
        secure.on('secureConnect', () => {
          secure.write(first);
          if (cancel) {
            secure.end();
            socket.destroy();
            release();
            return;
          }
          pipeCounted(socket, secure, grant!.p, 'db', DB_ALIAS, port, release);
        });
      });
      raw.on('close', () => {
        if (!answered) bail('the database pooler closed the connection');
      });
    }
  }

  // ws:// through absolute-form with Upgrade: forward the head, then pipe both ways.
  server.on('upgrade', async (req: http.IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on('error', () => undefined);
    let target: URL;
    try {
      target = new URL(req.url ?? '');
    } catch {
      return refuseSocket(socket, 400, 'absolute-form request required');
    }
    const port = target.port ? Number(target.port) : 80;
    const d = await decide(req.headers['proxy-authorization'], target.hostname, port);
    log({ ts: new Date().toISOString(), project: d.ok ? d.grant.p : (d.project ?? null), kind: 'upgrade', host: target.hostname, port, decision: d.ok ? 'allow' : 'deny', reason: d.ok ? undefined : d.reason });
    if (!d.ok) return refuseSocket(socket, d.status, d.reason);
    const release = track(d.grant.p);
    if (!release) return refuseSocket(socket, 429, 'too many open connections for this project');
    const upstream = net.connect({ host: d.address, port: d.port });
    upstream.on('connect', () => {
      const lines = [`${req.method} ${target.pathname}${target.search} HTTP/1.1`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const name = req.rawHeaders[i];
        if (/^(proxy-authorization|proxy-connection|host)$/i.test(name)) continue;
        lines.push(`${name}: ${req.rawHeaders[i + 1]}`);
      }
      lines.push(`Host: ${target.host}`);
      upstream.write(lines.join('\r\n') + '\r\n\r\n');
      if (head?.length) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    upstream.on('error', () => refuseSocket(socket, 502, 'upstream connection failed'));
    const close = () => {
      release();
      upstream.destroy();
      socket.destroy();
    };
    upstream.on('close', close);
    socket.on('close', close);
  });

  server.headersTimeout = 30_000;
  server.requestTimeout = 0;
  return server;
}

// ── Postgres startup (the database route) ──────────────────────────────────────

const PG_SSL_REQUEST = 80877103;
const PG_GSS_REQUEST = 80877104;
const PG_CANCEL_REQUEST = 80877102;
const PG_PROTOCOLS = new Set([196608 /* 3.0 */, 196610 /* 3.2 */]);
/** Startup settings a function may send: identification and formatting only (no role, no options, no replication). */
const PG_STARTUP_ALLOWED = new Set([
  'user', 'database', 'application_name', 'fallback_application_name', 'client_encoding', 'datestyle', 'timezone',
  'extra_float_digits', 'search_path', 'intervalstyle', 'standard_conforming_strings', 'options',
]);

export interface PgStartup {
  version: number;
  params: Array<[string, string]>;
}

/** The startup message's version and settings, or null when it is not a well-formed 3.x startup. */
export function parseStartup(msg: Buffer): PgStartup | null {
  const version = msg.readInt32BE(4);
  if (!PG_PROTOCOLS.has(version)) return null;
  const params: Array<[string, string]> = [];
  let i = 8;
  for (;;) {
    if (i >= msg.length) return null;
    if (msg[i] === 0) return i === msg.length - 1 ? { version, params } : null;
    const kEnd = msg.indexOf(0, i);
    if (kEnd < 0) return null;
    const vEnd = msg.indexOf(0, kEnd + 1);
    if (vEnd < 0) return null;
    params.push([msg.subarray(i, kEnd).toString('utf8'), msg.subarray(kEnd + 1, vEnd).toString('utf8')]);
    i = vEnd + 1;
    if (params.length > 64) return null;
  }
}

/** Why a startup is refused for the grant (null = fine): exactly the grant's role and database, harmless settings only. */
export function startupProblem(s: PgStartup, want: { n: string; u: string }): string | null {
  const seen = new Set<string>();
  for (const [k, v] of s.params) {
    const key = k.toLowerCase();
    if (seen.has(key)) return `the startup setting ${k} is given twice`;
    seen.add(key);
    if (!PG_STARTUP_ALLOWED.has(key)) return `the startup setting ${k} is not allowed on the functions database path`;
    if (key === 'options' && v.trim() !== '') return 'startup options are not allowed on the functions database path';
  }
  const get = (name: string) => s.params.find(([k]) => k.toLowerCase() === name)?.[1];
  const user = get('user');
  const database = get('database') ?? user;
  if (user !== want.u) return 'this connection takes the user of BASEFYIO_DB_URL only';
  if (database !== want.n) return "this connection reaches the project's own database only";
  return null;
}

export function serializeStartup(s: PgStartup): Buffer {
  const parts: Buffer[] = [];
  for (const [k, v] of s.params) if (k.toLowerCase() !== 'options') parts.push(Buffer.from(`${k}\0${v}\0`, 'utf8'));
  const body = Buffer.concat([...parts, Buffer.from([0])]);
  const out = Buffer.alloc(8 + body.length);
  out.writeInt32BE(out.length, 0);
  out.writeInt32BE(s.version, 4);
  body.copy(out, 8);
  return out;
}

function sslRequest(): Buffer {
  const b = Buffer.alloc(8);
  b.writeInt32BE(8, 0);
  b.writeInt32BE(PG_SSL_REQUEST, 4);
  return b;
}

/** A Postgres ErrorResponse (FATAL, invalid authorization) the driver shows as the connection error. */
export function pgError(message: string): Buffer {
  const fields = Buffer.from(`SFATAL\0VFATAL\0C28000\0M${message}\0\0`, 'utf8');
  const out = Buffer.alloc(5 + fields.length);
  out.write('E', 0, 'latin1');
  out.writeInt32BE(4 + fields.length, 1);
  fields.copy(out, 5);
  return out;
}
