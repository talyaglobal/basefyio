import { createHash } from 'crypto';
import { createSecureContext, SecureContext } from 'tls';
import { DenyList, teamKey } from './gate-direct';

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
  /** The project's team, for the direct listener's per-team caps. Absent in files from older APIs. */
  teamId?: string;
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
  teamId?: string | null;
  dbName: string;
  dbUser: string;
  dbReadonlyUser?: string | null;
  extraRoles?: Array<{ roleName: string; kind?: string }>;
  dbCertificate?: { host: string; leafCertPem: string; leafKeyEnc: string } | null;
  /** A dedicated database (its own PostgreSQL): never listed, the gate's upstream is the shared one. */
  infrastructure?: { id: string } | null;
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
 * Platform roles and databases (`deny`) are never listed, whatever a project row says; nor is a project on a
 * dedicated database.
 */
export function buildGateTls(
  projects: GateTlsProject[],
  opts: { suffix: string; decryptKey: (enc: string) => string; onError?: (projectId: string, err: unknown) => void; deny?: DenyList },
): GateTlsFile {
  const deny = opts.deny ?? new DenyList();
  const hosts: GateTlsFile['hosts'] = {};
  for (const p of projects) {
    const c = p.dbCertificate;
    if (!c || !p.id || !p.dbName || !p.dbUser || p.infrastructure) continue;
    if (deny.database(p.dbName)) continue;
    const host = normaliseServerName(c.host);
    if (!host || host !== `${p.id.toLowerCase()}.${opts.suffix}`) continue;
    let key: string;
    try {
      key = opts.decryptKey(c.leafKeyEnc);
    } catch (err) {
      opts.onError?.(p.id, err);
      continue;
    }
    // The functions role (kind `function`) belongs to the platform and stays inside the cluster.
    const extra = (p.extraRoles ?? []).filter((r) => r.kind !== 'function').map((r) => r.roleName);
    const roles = [p.dbUser, p.dbReadonlyUser, ...extra].filter(ROLE_OK).filter((r) => !deny.role(r));
    hosts[host] = { projectId: p.id, ...(p.teamId ? { teamId: p.teamId } : {}), database: p.dbName, roles: [...new Set(roles)], cert: c.leafCertPem, key };
  }
  return { version: 1, hosts };
}

/**
 * Parse the file as read from disk; null when it is not one at all (the gate then keeps what it had). A host
 * entry that is malformed is left out (reported through onSkip) and the others load.
 */
export function parseGateTls(text: string, onSkip?: (host: string, reason: string) => void): GateTlsFile | null {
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
    const skip = (reason: string) => onSkip?.(host ?? JSON.stringify(String(name).slice(0, 80)), reason);
    if (!host || host !== name) {
      skip('not a host name');
      continue;
    }
    if (!h || typeof h.projectId !== 'string' || !h.projectId || typeof h.database !== 'string' || !h.database) {
      skip('no project or database');
      continue;
    }
    if (!Array.isArray(h.roles) || !h.roles.every(ROLE_OK)) {
      skip('invalid roles');
      continue;
    }
    if (typeof h.cert !== 'string' || !PEM_CERT.test(h.cert) || typeof h.key !== 'string' || !PEM_KEY.test(h.key)) {
      skip('no certificate or key');
      continue;
    }
    // teamId is optional: a file written by an older API has none, and each of its projects is its own team.
    const teamId = typeof h.teamId === 'string' && h.teamId ? h.teamId : undefined;
    hosts[host] = { projectId: h.projectId, ...(teamId ? { teamId } : {}), database: h.database, roles: [...h.roles], cert: h.cert, key: h.key };
  }
  return { version: 1, hosts };
}

export interface LoadedTlsHost {
  host: string;
  projectId: string;
  /** The key the per-team caps count under (the team, or the project itself when the file names no team). */
  team: string;
  database: string;
  roles: ReadonlySet<string>;
  context: SecureContext;
}

function material(h: GateTlsHost): string {
  return createHash('sha256').update(h.cert).update('\0').update(h.key).digest('hex');
}

/**
 * The loaded file: one TLS context per host. A certificate or key that does not load leaves that host out
 * (reported through onSkip, never with the key) and the others load. A host whose certificate and key are the
 * same as in `previous` keeps its context, so a reload costs nothing for hosts that did not change. Platform
 * roles and databases (`deny`) are dropped here too, whatever the file says.
 */
export class GateTlsState {
  private readonly byHost = new Map<string, LoadedTlsHost>();
  private readonly materials = new Map<string, string>();
  /** How many contexts this load built (the rest were reused). */
  readonly built: number = 0;

  constructor(
    file: GateTlsFile,
    opts: { previous?: GateTlsState | null; deny?: DenyList; onSkip?: (host: string, reason: string) => void } = {},
  ) {
    const deny = opts.deny ?? new DenyList();
    let built = 0;
    for (const [host, h] of Object.entries(file.hosts)) {
      if (deny.database(h.database)) {
        opts.onSkip?.(host, 'platform database');
        continue;
      }
      const m = material(h);
      let context = opts.previous?.materials.get(host) === m ? opts.previous.byHost.get(host)?.context : undefined;
      if (!context) {
        try {
          context = createSecureContext({ cert: h.cert, key: h.key, minVersion: 'TLSv1.2' });
          built++;
        } catch {
          opts.onSkip?.(host, 'certificate or key does not load');
          continue;
        }
      }
      const roles = new Set(h.roles.filter((r) => !deny.role(r)));
      this.byHost.set(host, { host, projectId: h.projectId, team: teamKey(h.projectId, h.teamId), database: h.database, roles, context });
      this.materials.set(host, m);
    }
    this.built = built;
  }

  get size(): number {
    return this.byHost.size;
  }

  lookup(serverName: unknown): LoadedTlsHost | null {
    const n = normaliseServerName(serverName);
    return n ? this.byHost.get(n) ?? null : null;
  }
}
