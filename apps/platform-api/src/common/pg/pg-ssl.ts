/**
 * TLS for the API's own node-postgres connections to PostgreSQL servers the platform runs.
 *
 * One switch, POSTGRES_TLS_MODE, off by default so an install without TLS behaves exactly as
 * before (every helper below then returns `undefined` / `{}` and the call sites pass nothing new
 * to `pg`). Once it is on, a connection to a platform-owned host gets an explicit `ssl` object, so
 * node-postgres sends SSLRequest and fails when the server answers "no TLS": there is no silent
 * fallback to plaintext.
 *
 *   POSTGRES_TLS_MODE     off | require | verify-ca | verify-full      (default off)
 *                         require:     encrypt, do not check the certificate (what Prisma's
 *                                      sslmode=require does today)
 *                         verify-ca:   encrypt, certificate must chain to POSTGRES_TLS_CA_FILE
 *                         verify-full: verify-ca plus the host name must match the certificate
 *   POSTGRES_TLS_CA_FILE  PEM bundle; required by verify-ca and verify-full
 *   POSTGRES_TLS_HOSTS    extra platform-owned host names, comma separated (for example a
 *                         dedicated project database that serves TLS). POSTGRES_HOST is always
 *                         owned. An entry starting with a dot is a domain suffix:
 *                         `.basefyio-compute.svc` owns every dedicated compute cluster's
 *                         `p-<id>-rw.basefyio-compute.svc`, whose pg_hba accepts TLS only.
 *
 * Hosts the platform does not own (Supabase imports, a customer's foreign database, a PITR
 * recovery cluster) never get TLS from here: the helpers return `undefined` for them and the
 * call site keeps whatever it did before, including an sslmode inside a connection string.
 *
 * Deliberately no global PGSSLMODE: psql/pg_dump children would inherit it, and node-postgres
 * would apply it to external hosts too.
 */
import { readFileSync } from 'fs';
import type { ConnectionOptions } from 'tls';

export const PLATFORM_PG_TLS_MODES = ['off', 'require', 'verify-ca', 'verify-full'] as const;
export type PlatformPgTlsMode = (typeof PLATFORM_PG_TLS_MODES)[number];

export interface PlatformPgTlsSettings {
  mode: PlatformPgTlsMode;
  caFile: string | null;
  /** Normalised owned host names (lowercase, no trailing dot). */
  hosts: string[];
}

const normaliseHost = (h: string): string => h.trim().toLowerCase().replace(/\.$/, '');

let cachedKey: string | null = null;
let cachedSettings: PlatformPgTlsSettings | null = null;
const caCache = new Map<string, Buffer>();

/**
 * Reads and validates the switch. Throws on an unknown mode or a verify mode without a CA file,
 * so a typo fails the boot (configuration.ts calls this) instead of quietly meaning "off".
 */
export function platformPgTlsSettings(env: NodeJS.ProcessEnv = process.env): PlatformPgTlsSettings {
  const key = [env.POSTGRES_TLS_MODE, env.POSTGRES_TLS_CA_FILE, env.POSTGRES_TLS_HOSTS, env.POSTGRES_HOST].join('\u0000');
  if (env === process.env && key === cachedKey && cachedSettings) return cachedSettings;

  const raw = (env.POSTGRES_TLS_MODE ?? '').trim().toLowerCase();
  const mode = (raw === '' ? 'off' : raw) as PlatformPgTlsMode;
  if (!PLATFORM_PG_TLS_MODES.includes(mode)) {
    throw new Error(`POSTGRES_TLS_MODE must be one of ${PLATFORM_PG_TLS_MODES.join(', ')} (got "${env.POSTGRES_TLS_MODE}")`);
  }
  const caFile = (env.POSTGRES_TLS_CA_FILE ?? '').trim() || null;
  if ((mode === 'verify-ca' || mode === 'verify-full') && !caFile) {
    throw new Error(`POSTGRES_TLS_MODE=${mode} needs POSTGRES_TLS_CA_FILE (a PEM file with the server's CA)`);
  }
  if (mode !== 'off' && mode !== 'require' && caFile) {
    try {
      readCa(caFile);
    } catch (err: any) {
      throw new Error(`POSTGRES_TLS_CA_FILE cannot be read (${caFile}): ${err?.code ?? err?.message ?? err}`);
    }
  }
  const hosts = [env.POSTGRES_HOST || 'localhost', ...(env.POSTGRES_TLS_HOSTS ?? '').split(',')]
    .map(normaliseHost)
    .filter(Boolean);
  const settings: PlatformPgTlsSettings = { mode, caFile, hosts: [...new Set(hosts)] };
  if (env === process.env) {
    cachedKey = key;
    cachedSettings = settings;
  }
  return settings;
}

/** True when `host` is a PostgreSQL server the platform runs (POSTGRES_HOST or POSTGRES_TLS_HOSTS). */
export function isPlatformPgHost(host: string | null | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!host) return false;
  const h = normaliseHost(host);
  return platformPgTlsSettings(env).hosts.some((owned) =>
    owned.length > 1 && owned.startsWith('.') ? h.endsWith(owned) : owned === h,
  );
}

function readCa(file: string): Buffer {
  let ca = caCache.get(file);
  if (!ca) {
    ca = readFileSync(file);
    caCache.set(file, ca);
  }
  return ca;
}

/**
 * The `ssl` option for a node-postgres Pool/Client that connects to `host`.
 *
 * `undefined` when the switch is off or the host is not platform-owned: pass it straight through
 * (`ssl: platformPgSsl(host)`), or keep a site's own choice for foreign hosts with
 * `ssl: platformPgSsl(host) ?? previous`. `ssl: undefined` is what node-postgres sees when the key
 * is absent, so off means byte-identical behaviour.
 */
export function platformPgSsl(
  host: string | null | undefined,
  env: NodeJS.ProcessEnv = process.env,
): ConnectionOptions | undefined {
  const s = platformPgTlsSettings(env);
  if (s.mode === 'off' || !isPlatformPgHost(host, env)) return undefined;
  if (s.mode === 'require') return { rejectUnauthorized: false };
  const ca = readCa(s.caFile as string);
  if (s.mode === 'verify-ca') {
    // Chain must verify; the name is not checked (libpq verify-ca).
    return { ca, rejectUnauthorized: true, checkServerIdentity: () => undefined };
  }
  // verify-full: node-postgres sets servername to the host, tls checks the name.
  return { ca, rejectUnauthorized: true };
}

/**
 * Connection-string variant. For a platform-owned host with the switch on, the URL's own
 * sslmode/ssl parameters are removed (node-postgres would let them override `ssl`) and the
 * helper's `ssl` applies. Otherwise the string and `ssl` are returned as they were.
 */
export function platformPgConnectionString(
  connectionString: string,
  env: NodeJS.ProcessEnv = process.env,
): { connectionString: string; ssl: ConnectionOptions | undefined } {
  let url: URL;
  try {
    url = new URL(connectionString);
  } catch {
    return { connectionString, ssl: undefined };
  }
  const ssl = platformPgSsl(decodeURIComponent(url.hostname), env);
  if (!ssl) return { connectionString, ssl: undefined };
  for (const k of ['sslmode', 'ssl', 'sslcert', 'sslkey', 'sslrootcert', 'uselibpqcompat']) url.searchParams.delete(k);
  return { connectionString: url.toString(), ssl };
}

/**
 * libpq environment for a psql/pg_dump/pg_restore child that connects to `host`: PGSSLMODE
 * (and PGSSLROOTCERT for the verify modes) for an owned host with the switch on, else `{}`.
 * Spread it into that one child's env; never into process.env.
 */
export function platformPgChildEnv(
  host: string | null | undefined,
  env: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const s = platformPgTlsSettings(env);
  if (s.mode === 'off' || !isPlatformPgHost(host, env)) return {};
  return s.caFile && s.mode !== 'require'
    ? { PGSSLMODE: s.mode, PGSSLROOTCERT: s.caFile }
    : { PGSSLMODE: 'require' };
}

/** Test hook: forget the cached settings and CA bundle. */
export function resetPlatformPgTlsCache(): void {
  cachedKey = null;
  cachedSettings = null;
  caCache.clear();
}
