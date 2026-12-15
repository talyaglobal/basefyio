/**
 * fn-egress: the only door from a function sandbox to the outside (plan 3.1, Stage 2).
 *
 * An HTTP forward proxy: `CONNECT host:443` for https and WebSocket over TLS, absolute-form requests for plain
 * http (Upgrade passed through, so `ws://` works too). Every request must carry a per-project egress token in
 * `Proxy-Authorization` (Basic, password = token, minted by platform-api). The proxy then:
 *   - allows ports 80 and 443 only;
 *   - checks the host against the project's allow-list from the token (`*` = any public host);
 *   - resolves the name itself and refuses unless every address is public (shared rules, public-address.ts);
 *   - connects to the address it checked, never to the name again (no DNS-rebinding window);
 *   - caps concurrent connections per project, and logs host names only (never paths, headers or bodies).
 * Build tokens (`b: true`) reach the package registries only.
 *
 * It holds no platform secret: only the key that verifies egress tokens.
 */
import http from 'node:http';
import net from 'node:net';
import { lookup } from 'node:dns/promises';
import type { Duplex } from 'node:stream';
import { hostAllowed, verifyEgressToken, type EgressGrant } from './fn-wire.ts';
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
  /** Ports a function may reach; 80 and 443 unless a test says otherwise. */
  allowedPorts?: number[];
  log?: (line: Record<string, unknown>) => void;
  resolve?: (host: string) => Promise<string[]>;
}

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

/** A refusal names the project when the token was valid, so the host log can attribute it (Stage 19). */
type Decision = { ok: true; address: string; port: number; grant: EgressGrant } | { ok: false; status: number; reason: string; project?: string };

export function createEgressProxy(opts: EgressOptions): http.Server {
  const buildHosts = opts.buildHosts ?? DEFAULT_BUILD_HOSTS;
  const maxConns = opts.maxConnectionsPerProject ?? 64;
  const idle = opts.idleTimeoutMs ?? 5 * 60_000;
  const testPublic = new Set(opts.testPublicAddresses ?? []);
  const log = opts.log ?? ((line) => process.stdout.write(JSON.stringify(line) + '\n'));
  const resolve =
    opts.resolve ??
    (async (host: string) => (await lookup(host, { all: true, verbatim: true })).map((a) => a.address));
  const open = new Map<string, number>();
  const ALLOWED_PORTS = new Set(opts.allowedPorts ?? [80, 443]);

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

  async function decide(authHeader: string | undefined, rawHost: string, port: number): Promise<Decision> {
    const grant = grantOf(authHeader);
    if (!grant) return { ok: false, status: 407, reason: 'no valid egress token' };
    const d = await decideFor(grant, rawHost, port);
    return d.ok ? d : { ...d, project: grant.p };
  }

  async function decideFor(grant: EgressGrant, rawHost: string, port: number): Promise<Decision> {
    const host = rawHost.toLowerCase().replace(/^\[|\]$/g, '');
    if (!ALLOWED_PORTS.has(port)) return { ok: false, status: 403, reason: `port ${port} is not allowed (80 and 443 only)` };
    if (net.isIP(host)) {
      if (!publicAddress(host)) return { ok: false, status: 403, reason: 'address is not public' };
      // A build grant reaches the registry names only, never a bare address (LOW-1).
      if (grant.b ? !hostAllowed(host, buildHosts) : !hostAllowed(host, grant.h)) return { ok: false, status: 403, reason: 'host is not on the allow-list' };
      return { ok: true, address: host, port, grant };
    }
    if (!isPlausiblePublicHostname(host) && !testPublic.size) return { ok: false, status: 403, reason: 'host name is not public' };
    const allowed = grant.b ? hostAllowed(host, buildHosts) : hostAllowed(host, grant.h);
    if (!allowed) return { ok: false, status: 403, reason: 'host is not on the allow-list' };
    let addresses: string[];
    try {
      addresses = await resolve(host);
    } catch {
      return { ok: false, status: 502, reason: 'host could not be resolved' };
    }
    if (!addresses.length) return { ok: false, status: 502, reason: 'host could not be resolved' };
    if (addresses.some((a) => !publicAddress(a))) return { ok: false, status: 403, reason: 'host resolves to a non-public address' };
    return { ok: true, address: addresses[0], port, grant };
  }

  function track(project: string): (() => void) | null {
    const n = open.get(project) ?? 0;
    if (n >= maxConns) return null;
    open.set(project, n + 1);
    let done = false;
    return () => {
      if (done) return;
      done = true;
      const left = (open.get(project) ?? 1) - 1;
      if (left <= 0) open.delete(project);
      else open.set(project, left);
    };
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
      res.writeHead(up.statusCode ?? 502, up.headers);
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

  // https and wss: CONNECT host:port
  server.on('connect', async (req: http.IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on('error', () => undefined);
    const hp = splitHostPort(req.url ?? '', 443);
    if (!hp) return refuseSocket(socket, 400 as number, 'bad CONNECT target');
    const d = await decide(req.headers['proxy-authorization'], hp.host, hp.port);
    log({ ts: new Date().toISOString(), project: d.ok ? d.grant.p : (d.project ?? null), kind: 'connect', host: hp.host, port: hp.port, decision: d.ok ? 'allow' : 'deny', reason: d.ok ? undefined : d.reason });
    if (!d.ok) return refuseSocket(socket, d.status, d.reason);
    const release = track(d.grant.p);
    if (!release) return refuseSocket(socket, 429, 'too many open connections for this project');
    const upstream = net.connect({ host: d.address, port: d.port });
    upstream.setTimeout(idle, () => upstream.destroy());
    upstream.on('connect', () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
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
