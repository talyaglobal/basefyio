import { Agent as HttpsAgent } from 'https';
import { lookup as dnsLookup, Resolver as DnsResolver } from 'dns/promises';
import { BlockList, isIP, connect as netConnect, type Socket } from 'net';
import { checkServerIdentity, connect as tlsConnect, rootCertificates, type ConnectionOptions, type TLSSocket } from 'tls';
import { Client, type PoolConfig } from 'pg';
import { isPlausiblePublicHostname, isPublicAddress, parseIPv6 } from '../../../common/net/public-address';
import { createPinnedFetch } from '../../flows/pinned-fetch';
import { meterPgClient, type PgWireLimits } from './pg-wire-meter';

/**
 * The only way a migration reaches a source (plan: migration-sources, section 3).
 *
 * A source is a host and port a user typed, dialled from inside our network, so the dialer:
 *  - refuses names that only resolve inside (single labels, localhost, .local, .internal);
 *  - resolves the name itself and checks EVERY answer: each must be a public unicast address
 *    (`isPublicAddress`, which also judges IPv4-mapped, NAT64 and 6to4 forms by the IPv4 they carry) and must not
 *    sit in MIGRATION_DENY_CIDRS (our own node and load-balancer addresses, which skip the cloud firewall when
 *    dialled from inside), neither as itself nor as the IPv4 address an IPv6 form carries;
 *  - connects to the address it checked; the name travels only as the TLS server name, so a second lookup can
 *    never send the connection elsewhere;
 *  - does all of that again on every connection and reconnect, so a name that answers with a public address at
 *    validation and a private one later (DNS rebinding) is refused the second time;
 *  - only speaks TLS, verified against the system trust store (plus any CA a source pins). An unverified
 *    connection needs the user's explicit "trust this certificate" (`trustCertificate: true`), and is logged.
 *  - follows no redirect and uses no proxy (HTTP sources).
 */

/** Ports never dialled, even on a public address: Docker, etcd, the Kubernetes API and kubelet. */
export const DENIED_SOURCE_PORTS: ReadonlySet<number> = new Set([2375, 2376, 2379, 2380, 6443, 10250, 10255]);

/** 443 (HTTPS sources), and 1024-65535 minus the deny list (database ports). */
export function isAllowedSourcePort(port: number): boolean {
  if (!Number.isInteger(port)) return false;
  if (port === 443) return true;
  return port >= 1024 && port <= 65535 && !DENIED_SOURCE_PORTS.has(port);
}

export type SafeDialErrorCode = 'not_allowed' | 'unresolvable' | 'bad_port' | 'misconfigured';

/** A refusal. The message is the same for every refused address so it cannot be used to map a network. */
export class SafeDialError extends Error {
  constructor(
    readonly code: SafeDialErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'SafeDialError';
  }
}

export interface ResolvedAddress {
  address: string;
  family: number;
}

export type Resolver = (host: string) => Promise<ResolvedAddress[]>;

export interface CheckedAddress {
  /** The name as the user gave it (lower case, no brackets, no trailing dot). */
  host: string;
  /** The checked address the connection must go to. */
  address: string;
  family: 4 | 6;
  port: number;
}

/** How a source's certificate is checked. */
export interface SourceTls {
  /** Extra trust anchors, added to the system's (a provider that signs with its own CA). */
  ca?: string[];
  /**
   * The user's explicit "trust this certificate": the connection is encrypted but the certificate is not
   * verified. Only honoured when `true` is passed; never a default (owner decision 4).
   */
  trustCertificate?: boolean;
}

/** The TLS options a MySQL source connection takes (mysql2's `ssl`). */
export interface MysqlSslOptions {
  rejectUnauthorized: boolean;
  verifyIdentity: boolean;
  minVersion: 'TLSv1.2';
  ca?: string[];
}

/** The TLS options a SQL Server source connection takes (tedious `options`); never `encrypt: false`. */
export interface MssqlTlsOptions {
  encrypt: true;
  trustServerCertificate: boolean;
  cryptoCredentialsDetails: { minVersion: 'TLSv1.2'; ca?: string[] };
}

/** SRV and TXT lookups (a `mongodb+srv://` seed list). */
export interface RecordDns {
  resolveSrv(name: string): Promise<Array<{ name: string; port: number; priority?: number; weight?: number }>>;
  resolveTxt(name: string): Promise<string[][]>;
}

/** A resolver that asks public DNS servers only, never the cluster's: A/AAAA for the dialer, SRV and TXT for seeds. */
export interface PublicDns extends RecordDns {
  resolve: Resolver;
}

/** MIGRATION_DNS_SERVERS: comma-separated resolver addresses; unset means Cloudflare and Google. */
export const DEFAULT_DNS_SERVERS = ['1.1.1.1', '8.8.8.8'];

export function dnsServersFrom(env: NodeJS.ProcessEnv = process.env): string[] {
  const list = String(env.MIGRATION_DNS_SERVERS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  return list.length ? list : DEFAULT_DNS_SERVERS;
}

/**
 * The public resolver. A name that only the cluster's DNS knows (a service, a pod) does not resolve here, so it
 * reads like any name that does not exist. A list that is not valid (MIGRATION_DNS_SERVERS) resolves nothing
 * (fail closed).
 */
export function publicDns(env: NodeJS.ProcessEnv = process.env): PublicDns {
  const resolver = new DnsResolver({ timeout: 3000, tries: 2 });
  let broken: SafeDialError | null = null;
  try {
    resolver.setServers(dnsServersFrom(env));
  } catch {
    broken = new SafeDialError('misconfigured', 'MIGRATION_DNS_SERVERS has an entry that is not an address.');
  }
  const guard = () => {
    if (broken) throw broken;
  };
  return {
    async resolve(host) {
      guard();
      const [v4, v6] = await Promise.allSettled([resolver.resolve4(host), resolver.resolve6(host)]);
      const out: ResolvedAddress[] = [
        ...(v4.status === 'fulfilled' ? v4.value.map((address) => ({ address, family: 4 })) : []),
        ...(v6.status === 'fulfilled' ? v6.value.map((address) => ({ address, family: 6 })) : []),
      ];
      if (!out.length) throw v4.status === 'rejected' ? v4.reason : new Error('no address');
      return out;
    },
    async resolveSrv(name) {
      guard();
      return resolver.resolveSrv(name);
    },
    async resolveTxt(name) {
      guard();
      return resolver.resolveTxt(name);
    },
  };
}

/** Names only a cluster's DNS answers: a single label, `*.svc` and `*.cluster.local` (refused before any lookup). */
export function isClusterInternalName(host: string): boolean {
  const h = String(host ?? '').trim().toLowerCase().replace(/\.$/, '');
  if (isIP(h.replace(/^\[|\]$/g, ''))) return false;
  return !h.includes('.') || h.endsWith('.svc') || h.endsWith('.cluster.local') || h.includes('.svc.');
}

export interface SafeDialerOptions {
  /** Defaults to the system resolver (all answers, in the order the system gives them). */
  resolve?: Resolver;
  /**
   * Resolve through public DNS servers only (A/AAAA here, SRV and TXT through `recordDns()`), and refuse cluster
   * names before any lookup. Takes precedence over `resolve`. The MongoDB and PostgreSQL sources use it; the
   * other callers keep the system resolver.
   */
  publicDns?: PublicDns;
  /** Comma-separated CIDRs; defaults to the MIGRATION_DENY_CIDRS environment variable. */
  denyCidrs?: string;
  /** Where a "certificate not verified" connection is reported. */
  warn?: (message: string) => void;
  /** Connect timeout for raw TLS connections, ms. */
  connectTimeoutMs?: number;
}

const systemResolve: Resolver = async (host) => lookup(host);

async function lookup(host: string): Promise<ResolvedAddress[]> {
  return dnsLookup(host, { all: true, verbatim: true });
}

/**
 * The IPv4 address an IPv6 address carries, if it is a form that reaches that IPv4 host: IPv4-mapped
 * (::ffff:0:0/96), IPv4-compatible (::/96), NAT64 (64:ff9b::/96) and 6to4 (2002::/16). Teredo and the
 * NAT64 local-use prefix are never public (`isPublicAddress`), so they need no unwrapping (SEC-50).
 */
function embeddedIPv4(address: string): string | null {
  const b = parseIPv6(address);
  if (!b) return null;
  const zeros = (from: number, to: number) => b.slice(from, to).every((x) => x === 0);
  const v4 = (i: number) => `${b[i]}.${b[i + 1]}.${b[i + 2]}.${b[i + 3]}`;
  if (zeros(0, 10) && ((b[10] === 0xff && b[11] === 0xff) || (b[10] === 0 && b[11] === 0))) return v4(12);
  if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b && zeros(4, 12)) return v4(12);
  if (b[0] === 0x20 && b[1] === 0x02) return v4(2);
  return null;
}

/** A block list from `a.b.c.d/n, x:y::/n, a.b.c.d` (a bare address is a /32 or /128). Throws on a bad entry. */
export function parseDenyCidrs(raw: string | undefined): BlockList {
  const list = new BlockList();
  for (const entry of (raw ?? '').split(',').map((s) => s.trim()).filter(Boolean)) {
    const [addr, bits, extra] = entry.split('/');
    const family = isIP(addr);
    const max = family === 4 ? 32 : 128;
    const prefix = bits === undefined ? max : Number(bits);
    if (!family || extra !== undefined || !/^\d+$/.test(bits ?? String(max)) || prefix < 0 || prefix > max) {
      throw new SafeDialError('misconfigured', `MIGRATION_DENY_CIDRS has an entry that is not a CIDR: "${entry}"`);
    }
    list.addSubnet(addr, prefix, family === 4 ? 'ipv4' : 'ipv6');
  }
  return list;
}

/** Strip brackets and a trailing dot; lower case. */
function bareHost(host: string): string {
  return String(host ?? '').trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
}

const REFUSED = 'The source address is not allowed. Use a public host name or address.';

export class SafeDialer {
  private readonly resolver: Resolver;
  private readonly records: RecordDns | null;
  private readonly deny: BlockList | SafeDialError;
  private readonly warn: (message: string) => void;
  private readonly connectTimeoutMs: number;

  constructor(opts: SafeDialerOptions = {}) {
    this.resolver = opts.publicDns?.resolve ?? opts.resolve ?? systemResolve;
    this.records = opts.publicDns ?? null;
    this.warn = opts.warn ?? ((m) => console.warn(m));
    this.connectTimeoutMs = opts.connectTimeoutMs ?? 10_000;
    // A broken deny list refuses every dial (fail closed) instead of silently protecting nothing.
    try {
      this.deny = parseDenyCidrs(opts.denyCidrs ?? process.env.MIGRATION_DENY_CIDRS);
    } catch (err) {
      this.deny = err instanceof SafeDialError ? err : new SafeDialError('misconfigured', String(err));
    }
  }

  /** True when `address` (any spelling) is public and outside the deny list. */
  isAllowedAddress(address: string): boolean {
    if (this.deny instanceof SafeDialError) return false;
    const bare = String(address ?? '').replace(/^\[|\]$/g, '').split('%')[0];
    const family = isIP(bare);
    if (!family || !isPublicAddress(bare)) return false;
    if (family === 4) return !this.deny.check(bare, 'ipv4');
    // An IPv6 address is checked as itself and, when it carries one, as the IPv4 address it reaches: a deny
    // entry for our node must hold for its NAT64 and 6to4 spellings too (SEC-50).
    if (this.deny.check(bare, 'ipv6')) return false;
    const inner = embeddedIPv4(bare);
    return !(inner && this.deny.check(inner, 'ipv4'));
  }

  /**
   * Resolve `host` and check every answer; the first is the address to connect to. Called for every connection,
   * never cached, so a rebinding name is caught on the reconnect.
   */
  async check(host: string, port: number): Promise<CheckedAddress> {
    if (this.deny instanceof SafeDialError) throw this.deny;
    if (!isAllowedSourcePort(port)) {
      throw new SafeDialError('bad_port', `Port ${port} is not allowed for a source.`);
    }
    return { ...(await this.resolveChecked(host)), port };
  }

  /** SRV and TXT lookups through the same public servers, when this dialer has them. */
  recordDns(): RecordDns | null {
    return this.records;
  }

  /** Refuses, before any lookup, a name this dialer never resolves (also the name of an SRV or TXT query). */
  assertLookupName(host: string): void {
    const name = bareHost(host);
    if (!isPlausiblePublicHostname(name)) throw new SafeDialError('not_allowed', REFUSED);
    if (this.records && isClusterInternalName(name)) throw new SafeDialError('not_allowed', REFUSED);
  }

  /** The name resolved and every answer checked (no port rule): for driver lookups that carry no port. */
  async resolveChecked(host: string): Promise<Omit<CheckedAddress, 'port'>> {
    if (this.deny instanceof SafeDialError) throw this.deny;
    const name = bareHost(host);
    this.assertLookupName(name);

    let answers: ResolvedAddress[];
    if (isIP(name)) {
      answers = [{ address: name, family: isIP(name) }];
    } else {
      try {
        answers = await this.resolver(name);
      } catch {
        throw new SafeDialError('unresolvable', 'The source host name could not be resolved.');
      }
    }
    if (!answers?.length) throw new SafeDialError('unresolvable', 'The source host name could not be resolved.');
    // Every answer, not just the first: a client that retries the next address must not reach a private one.
    for (const a of answers) {
      if (!this.isAllowedAddress(a.address)) throw new SafeDialError('not_allowed', REFUSED);
    }
    // IPv4 first when the name has both: many hosts (our cluster included) have no IPv6 route, and the
    // client connects to this one address only, with no fallback to the other family.
    const pick = answers.find((a) => isIP(a.address) === 4) ?? answers[0];
    const first = pick.address.replace(/^\[|\]$/g, '');
    return { host: name, address: first, family: isIP(first) === 6 ? 6 : 4 };
  }

  /**
   * TLS options for a connection to `servername`. Verified by default; `trustCertificate: true` turns the
   * verification off for this one connection and says so in the log.
   */
  tlsOptions(servername: string, tls: SourceTls = {}): ConnectionOptions {
    const name = bareHost(servername);
    // SNI carries names only; an address literal is checked against the certificate's IP entries instead.
    const sni = isIP(name) ? undefined : name;
    if (tls.trustCertificate === true) {
      this.warn(`Source ${name}: certificate not verified, because the user chose to trust it.`);
      return { servername: sni, rejectUnauthorized: false };
    }
    return {
      servername: sni,
      rejectUnauthorized: true,
      ...(tls.ca?.length ? { ca: [...rootCertificates, ...tls.ca] } : {}),
      // Checked against the name the user gave, never the address the socket went to.
      checkServerIdentity: (_host: string, cert) => checkServerIdentity(name, cert),
    };
  }

  /**
   * node-postgres pool options for a source: every new connection resolves and checks the name again, connects
   * to the checked address, and negotiates verified TLS with the name as server name. Never plain. With `wire`, what
   * the server sends is metered and each query is timed on our side (net/pg-wire-meter.ts).
   */
  pgPoolConfig(
    params: Omit<PoolConfig, 'ssl' | 'host' | 'port' | 'Client' | 'connectionString' | 'stream'> & { host: string; port: number },
    tls: SourceTls = {},
    wire?: PgWireLimits,
  ): PoolConfig {
    const dialer = this;
    const name = bareHost(params.host);
    const port = params.port;
    const ssl = this.tlsOptions(name, tls);
    // Built per call (and not at import) so a test that replaces 'pg' only builds it when it asks for it.
    const CheckedClient = class extends (Client as any) {
      constructor(config?: unknown) {
        super(config);
        if (wire) meterPgClient(this, wire);
      }

      connect(callback?: (err: Error | null) => void): any {
        const run = dialer.check(name, port).then((target) => {
          (this as any).host = target.address;
          if ((this as any).connectionParameters) (this as any).connectionParameters.host = target.address;
          return super.connect();
        });
        if (typeof callback === 'function') {
          run.then(() => callback(null), (err: Error) => callback(err));
          return undefined;
        }
        return run;
      }
    };
    return { ...params, host: name, port, ssl, Client: CheckedClient as any };
  }

  /**
   * mysql2 `ssl` options for a source named `servername`. MySQL negotiates TLS inside its own protocol, on the socket
   * from `connectTcp` (already at the checked address): the driver then upgrades it before it sends the user name.
   * Verified by default, the certificate checked against the name the user gave (`verifyIdentity`; mysql2 skips
   * that check unless asked); `trustCertificate: true` turns verification off for this one connection, logged.
   */
  mysqlSsl(servername: string, tls: SourceTls = {}): MysqlSslOptions {
    const name = bareHost(servername);
    if (tls.trustCertificate === true) {
      this.warn(`Source ${name}: certificate not verified, because the user chose to trust it.`);
      return { rejectUnauthorized: false, verifyIdentity: false, minVersion: 'TLSv1.2' };
    }
    return {
      rejectUnauthorized: true,
      verifyIdentity: true,
      minVersion: 'TLSv1.2',
      ...(tls.ca?.length ? { ca: [...rootCertificates, ...tls.ca] } : {}),
    };
  }

  /**
   * TLS options for a SQL Server source named `servername` (the tedious driver). SQL Server negotiates TLS inside
   * its own protocol, on the socket from `connectTcp` (already at the checked address), before the login is sent;
   * the driver checks the certificate against the name the user gave (SNI for a name, the IP entries for an
   * address). Verified by default; `trustCertificate: true` turns verification off for this one connection, logged.
   */
  mssqlTls(servername: string, tls: SourceTls = {}): MssqlTlsOptions {
    const name = bareHost(servername);
    if (tls.trustCertificate === true) {
      this.warn(`Source ${name}: certificate not verified, because the user chose to trust it.`);
      return { encrypt: true, trustServerCertificate: true, cryptoCredentialsDetails: { minVersion: 'TLSv1.2' } };
    }
    return {
      encrypt: true,
      trustServerCertificate: false,
      cryptoCredentialsDetails: { minVersion: 'TLSv1.2', ...(tls.ca?.length ? { ca: [...rootCertificates, ...tls.ca] } : {}) },
    };
  }

  /** A verified TLS connection to `host:port` (for sources with their own protocol driver). */
  async connectTls(host: string, port: number, tls: SourceTls = {}): Promise<TLSSocket> {
    const target = await this.check(host, port);
    return new Promise<TLSSocket>((resolve, reject) => {
      const socket = tlsConnect({ host: target.address, port, ...this.tlsOptions(target.host, tls) });
      const timer = setTimeout(() => socket.destroy(new Error('connect timed out')), this.connectTimeoutMs);
      socket.once('secureConnect', () => {
        clearTimeout(timer);
        resolve(socket);
      });
      socket.once('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });
  }

  /**
   * A raw TCP socket to the checked address, for protocols that negotiate TLS in-band (STARTTLS-like). The
   * caller must upgrade it with `tlsOptions` before sending a credential.
   */
  async connectTcp(host: string, port: number): Promise<{ socket: Socket; target: CheckedAddress }> {
    const target = await this.check(host, port);
    const socket = netConnect({ host: target.address, port, family: target.family });
    return { socket, target };
  }

  /**
   * A DNS lookup for drivers that take one (`lookup` option): every name the driver asks about, including
   * replica-set members a server announces, is resolved and checked here.
   */
  lookup() {
    return (hostname: string, options: unknown, callback?: (...args: any[]) => void): void => {
      const cb = (typeof options === 'function' ? options : callback) as (...args: any[]) => void;
      const all = typeof options === 'object' && options !== null && (options as { all?: boolean }).all;
      this.resolveChecked(hostname)
        .then((t) => (all ? cb(null, [{ address: t.address, family: t.family }]) : cb(null, t.address, t.family)))
        .catch((err) => cb(err));
    };
  }

  /**
   * `fetch` for HTTPS sources: https only, checked on every request, redirects refused, no proxy. The body is
   * buffered; `maxResponseBytes` caps it (the request fails above it); `timeoutMs` fails a request whose server
   * stays silent that long; the caller's AbortSignal (init.signal) aborts a request in flight.
   */
  fetch(opts: { maxResponseBytes?: number; timeoutMs?: number; tls?: SourceTls } = {}): typeof fetch {
    // With `tls`, the certificate is checked as for the other sources (tlsOptions): the system's roots plus the
    // user's CA, against the name in the URL; or not checked, by the user's explicit choice. One agent per name.
    const agents = new Map<string, HttpsAgent>();
    const tls = opts.tls;
    const httpsAgent = tls
      ? (u: URL) => {
          let agent = agents.get(u.hostname);
          if (!agent) {
            agent = new HttpsAgent({ ...this.tlsOptions(u.hostname, tls), minVersion: 'TLSv1.2', keepAlive: false });
            agents.set(u.hostname, agent);
          }
          return agent;
        }
      : undefined;
    return createPinnedFetch(async (url: string) => {
      let u: URL;
      try {
        u = new URL(url);
      } catch {
        throw new SafeDialError('not_allowed', REFUSED);
      }
      if (u.protocol !== 'https:') throw new SafeDialError('not_allowed', 'Sources are reached over HTTPS only.');
      const t = await this.check(u.hostname, u.port ? Number(u.port) : 443);
      return { address: t.address, family: t.family };
    }, { maxResponseBytes: opts.maxResponseBytes, timeoutMs: opts.timeoutMs, ...(httpsAgent ? { httpsAgent } : {}) });
  }
}

/** MIGRATION_SAFE_DIAL=off is the kill switch back to the pre-dialer Supabase route (unpinned, unverified). */
export function safeDialEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return String(env.MIGRATION_SAFE_DIAL ?? '').trim().toLowerCase() !== 'off';
}
