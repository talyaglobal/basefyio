import { createSecureContext, SecureContext } from 'tls';

/**
 * Per-project server certificates for the database gate (gate-tls.json), written by the API next to
 * gate-rules.json and read by the gate sidecar. The gate chooses the certificate by the name the client sends
 * (SNI): `<projectId>.<DB_TLS_HOST_SUFFIX>`. Only server certificates and their keys are in this file, never a
 * CA key. The file is written with mode 0600.
 *
 * Each host also says which database and which login roles belong to it, which the direct listener enforces.
 */
export interface GateTlsHost {
  projectId: string;
  database: string;
  /** The project's login roles: owner, read-only companion, extra login roles. */
  roles: string[];
  cert: string;
  key: string;
}

export interface GateTlsFile {
  version: 1;
  hosts: Record<string, GateTlsHost>;
}

/** What the gate needs to know about one project; matches the pooler's own project query. */
export interface GateTlsProject {
  id?: string;
  dbName: string;
  dbUser: string;
  dbReadonlyUser?: string | null;
  extraRoles?: Array<{ roleName: string }>;
  dbCertificate?: { host: string; leafCertPem: string; leafKeyEnc: string } | null;
}

const HOST_RE = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const ROLE_OK = (r: unknown): r is string => typeof r === 'string' && r.length > 0 && r.length <= 63 && !/[\0\r\n]/.test(r);
const PEM_CERT = /-----BEGIN CERTIFICATE-----[\s\S]+-----END CERTIFICATE-----/;
const PEM_KEY = /-----BEGIN (?:EC |)PRIVATE KEY-----[\s\S]+-----END (?:EC |)PRIVATE KEY-----/;

/** Lower case, no trailing dot: how a client's SNI is compared with the hosts in the file. */
export function normaliseServerName(name: unknown): string | null {
  if (typeof name !== 'string' || !name) return null;
  const n = name.toLowerCase().replace(/\.$/, '');
  return HOST_RE.test(n) ? n : null;
}

/**
 * The file's content for the given projects. A project is listed only when its certificate is for the host the
 * current suffix gives it; a key that cannot be decrypted leaves that one project out (reported through onError).
 */
export function buildGateTls(
  projects: GateTlsProject[],
  opts: { suffix: string; decryptKey: (enc: string) => string; onError?: (projectId: string, err: unknown) => void },
): GateTlsFile {
  const hosts: GateTlsFile['hosts'] = {};
  for (const p of projects) {
    const c = p.dbCertificate;
    if (!c || !p.id || !p.dbName || !p.dbUser) continue;
    const host = normaliseServerName(c.host);
    if (!host || host !== `${p.id.toLowerCase()}.${opts.suffix}`) continue;
    let key: string;
    try {
      key = opts.decryptKey(c.leafKeyEnc);
    } catch (err) {
      opts.onError?.(p.id, err);
      continue;
    }
    const roles = [p.dbUser, p.dbReadonlyUser, ...(p.extraRoles ?? []).map((r) => r.roleName)].filter(ROLE_OK);
    hosts[host] = { projectId: p.id, database: p.dbName, roles: [...new Set(roles)], cert: c.leafCertPem, key };
  }
  return { version: 1, hosts };
}

/** Parse the file as read from disk; null when it is not one (the gate then keeps what it had). */
export function parseGateTls(text: string): GateTlsFile | null {
  let raw: any;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!raw || raw.version !== 1 || typeof raw.hosts !== 'object' || raw.hosts === null || Array.isArray(raw.hosts)) return null;
  const hosts: GateTlsFile['hosts'] = {};
  for (const [name, h] of Object.entries<any>(raw.hosts)) {
    const host = normaliseServerName(name);
    if (!host || host !== name) return null;
    if (!h || typeof h.projectId !== 'string' || !h.projectId || typeof h.database !== 'string' || !h.database) return null;
    if (!Array.isArray(h.roles) || !h.roles.every(ROLE_OK)) return null;
    if (typeof h.cert !== 'string' || !PEM_CERT.test(h.cert) || typeof h.key !== 'string' || !PEM_KEY.test(h.key)) return null;
    hosts[host] = { projectId: h.projectId, database: h.database, roles: [...h.roles], cert: h.cert, key: h.key };
  }
  return { version: 1, hosts };
}

export interface LoadedTlsHost {
  host: string;
  projectId: string;
  database: string;
  roles: ReadonlySet<string>;
  context: SecureContext;
}

/**
 * The loaded file: one TLS context per host. Building it throws when any certificate or key does not load, so
 * the gate keeps the previous state rather than serving half a file.
 */
export class GateTlsState {
  private readonly byHost = new Map<string, LoadedTlsHost>();

  constructor(file: GateTlsFile) {
    for (const [host, h] of Object.entries(file.hosts)) {
      const context = createSecureContext({ cert: h.cert, key: h.key, minVersion: 'TLSv1.2' });
      this.byHost.set(host, { host, projectId: h.projectId, database: h.database, roles: new Set(h.roles), context });
    }
  }

  get size(): number {
    return this.byHost.size;
  }

  lookup(serverName: unknown): LoadedTlsHost | null {
    const n = normaliseServerName(serverName);
    return n ? this.byHost.get(n) ?? null : null;
  }
}
