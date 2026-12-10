/**
 * Tenant isolation on a shared Postgres cluster: which databases a project's roles may
 * CONNECT to (#339).
 *
 * Every project database is created with `REVOKE CONNECT … FROM PUBLIC`, and only the
 * project's own roles are granted CONNECT. Two gaps remain on an older cluster:
 *
 *  - databases created before that revoke (or restored without it) still let PUBLIC, and so
 *    every other tenant's role, connect;
 *  - the platform's own databases (`postgres`, the control plane, the identity store, the
 *    templates) keep Postgres' default `CONNECT` for PUBLIC.
 *
 * This module is pure: it turns the cluster's CONNECT grants and the projects' role lists into
 * findings and the statements that close them. `scripts/harden-tenant-connect.ts` reads the
 * cluster, prints the plan, and applies it only with `--apply`. Nothing here runs on its own.
 *
 * Statements it can emit, all idempotent:
 *  - `REVOKE CONNECT ON DATABASE <project db> FROM PUBLIC`;
 *  - `REVOKE CONNECT ON DATABASE <db> FROM <tenant role>` for a tenant role granted CONNECT on
 *    a database that is not its own project's;
 *  - `REVOKE CONNECT ON DATABASE <db> FROM <shared request role>`: `anon`, `authenticated` and
 *    `service_role` are cluster-wide and every project's owner role is a member of all three, so
 *    a CONNECT granted to one of them on any database opens it to every tenant;
 *  - for a platform database the operator names explicitly (`closeSystem`):
 *    `GRANT CONNECT … TO <owner>` and to every role in `keepConnect`, then
 *    `REVOKE CONNECT … FROM PUBLIC`. Only named databases are touched, because a service that
 *    connects to one of them as a role other than its owner would lose access.
 *
 * Out of scope: the names in `pg_database` / `pg_roles` stay visible to every role. Postgres
 * has no per-row filter on shared catalogs; hiding them means revoking SELECT on those catalogs
 * from PUBLIC, which breaks common clients and drivers (an owner decision, not done here).
 */

export interface ConnectGrant {
  datname: string;
  /** Database owner (pg_database.datdba). */
  owner: string;
  /** `PUBLIC` or a role name holding CONNECT (from aclexplode, including the default ACL). */
  grantee: string;
}

export interface TenantProjectRoles {
  dbName: string;
  /** Roles of this project that may connect to its database: owner role, read-only role, extra roles. */
  roles: string[];
}

export interface HardeningOptions {
  /** Platform databases to close to PUBLIC (explicit opt-in, e.g. ['keycloak', 'kolaybase']). */
  closeSystem?: string[];
  /** Roles that keep CONNECT on the closed platform databases besides each database's owner. */
  keepConnect?: string[];
  /**
   * Cluster-wide roles every tenant role is a member of (default: the RLS request roles). A CONNECT
   * granted to one of them reaches every tenant, so it is always revoked.
   */
  sharedRoles?: string[];
}

/** The RLS request roles rls-bootstrap.sql creates once per cluster and grants to every project owner. */
export const SHARED_REQUEST_ROLES = ['anon', 'authenticated', 'service_role'];

export type FindingKind =
  | 'project_db_open_to_public'
  | 'tenant_role_on_foreign_db'
  | 'shared_role_connect'
  | 'system_db_open_to_public'
  | 'system_db_left_open';

export interface Finding {
  kind: FindingKind;
  datname: string;
  role?: string;
  /** Whether the plan contains a statement that fixes it. */
  fixed: boolean;
}

export interface HardeningPlan {
  findings: Finding[];
  statements: string[];
}

const IDENT_RE = /^[A-Za-z0-9_][A-Za-z0-9_\-.]{0,62}$/;

/** Double-quotes an identifier; refuses anything that does not look like a database or role name. */
export function quoteIdent(name: string): string {
  if (!IDENT_RE.test(name)) throw new Error(`Refusing unexpected identifier: ${JSON.stringify(name)}`);
  return `"${name.replace(/"/g, '""')}"`;
}

/** Databases Postgres creates itself; never a project's. */
export const TEMPLATE_DBS = ['template0', 'template1'];

/**
 * The SQL that reads every CONNECT grant on the cluster, PUBLIC included. A NULL `datacl`
 * means the default ACL, which grants CONNECT to PUBLIC; `acldefault` makes that explicit.
 */
export const CONNECT_GRANTS_SQL = `
SELECT d.datname,
       pg_get_userbyid(d.datdba) AS owner,
       CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END AS grantee
FROM pg_database d
CROSS JOIN LATERAL aclexplode(COALESCE(d.datacl, acldefault('d', d.datdba))) a
WHERE a.privilege_type = 'CONNECT'
ORDER BY d.datname, grantee`;

export function planTenantConnectHardening(
  grants: readonly ConnectGrant[],
  projects: readonly TenantProjectRoles[],
  opts: HardeningOptions = {},
): HardeningPlan {
  const findings: Finding[] = [];
  const statements: string[] = [];
  const push = (sql: string) => {
    if (!statements.includes(sql)) statements.push(sql);
  };

  const projectDbs = new Map<string, Set<string>>();
  const tenantRoles = new Set<string>();
  for (const p of projects) {
    const set = projectDbs.get(p.dbName) ?? new Set<string>();
    for (const r of p.roles) {
      if (!r) continue;
      set.add(r);
      tenantRoles.add(r);
    }
    projectDbs.set(p.dbName, set);
  }
  const sharedRoles = new Set(opts.sharedRoles ?? SHARED_REQUEST_ROLES);
  const closeSystem = new Set(opts.closeSystem ?? []);
  for (const db of closeSystem) {
    if (projectDbs.has(db)) throw new Error(`${db} is a project database; it is hardened without --close-system`);
    if (db === 'template0') throw new Error('template0 does not accept connections; leave it alone');
  }

  const byDb = new Map<string, ConnectGrant[]>();
  for (const g of grants) {
    const list = byDb.get(g.datname) ?? [];
    list.push(g);
    byDb.set(g.datname, list);
  }

  for (const [datname, rows] of byDb) {
    if (datname === 'template0') continue; // datallowconn = false
    const own = projectDbs.get(datname);
    const publicOpen = rows.some((r) => r.grantee === 'PUBLIC');

    if (own) {
      if (publicOpen) {
        findings.push({ kind: 'project_db_open_to_public', datname, fixed: true });
        push(`REVOKE CONNECT ON DATABASE ${quoteIdent(datname)} FROM PUBLIC;`);
      }
    } else if (publicOpen) {
      if (closeSystem.has(datname)) {
        findings.push({ kind: 'system_db_open_to_public', datname, fixed: true });
        const keep = new Set([rows[0].owner, ...(opts.keepConnect ?? [])]);
        for (const role of keep) {
          if (sharedRoles.has(role)) throw new Error(`Refusing to keep a shared request role (${role}) on ${datname}`);
          if (tenantRoles.has(role)) throw new Error(`Refusing to keep a tenant role (${role}) on ${datname}`);
          push(`GRANT CONNECT ON DATABASE ${quoteIdent(datname)} TO ${quoteIdent(role)};`);
        }
        push(`REVOKE CONNECT ON DATABASE ${quoteIdent(datname)} FROM PUBLIC;`);
      } else {
        findings.push({ kind: 'system_db_left_open', datname, fixed: false });
      }
    }

    for (const r of rows) {
      if (sharedRoles.has(r.grantee) && r.grantee !== r.owner) {
        findings.push({ kind: 'shared_role_connect', datname, role: r.grantee, fixed: true });
        push(`REVOKE CONNECT ON DATABASE ${quoteIdent(datname)} FROM ${quoteIdent(r.grantee)};`);
        continue;
      }
      if (r.grantee === 'PUBLIC' || !tenantRoles.has(r.grantee)) continue;
      if (own?.has(r.grantee)) continue;
      // A tenant role that owns a database it is not listed on is odd but not ours to change here.
      if (r.grantee === r.owner) continue;
      findings.push({ kind: 'tenant_role_on_foreign_db', datname, role: r.grantee, fixed: true });
      push(`REVOKE CONNECT ON DATABASE ${quoteIdent(datname)} FROM ${quoteIdent(r.grantee)};`);
    }
  }

  return { findings, statements };
}

/**
 * The CONNECT a role really has, through PUBLIC, direct grants and every role it is a member of.
 * The grant-based plan above cannot see a path through role membership; this is the check that
 * the result holds. `$1` is the list of tenant roles to test.
 */
export const EFFECTIVE_CONNECT_SQL = `
SELECT r.rolname AS role, d.datname
FROM pg_roles r
CROSS JOIN pg_database d
WHERE r.rolname = ANY($1::text[])
  AND d.datallowconn
  AND has_database_privilege(r.oid, d.oid, 'CONNECT')
ORDER BY r.rolname, d.datname`;

export interface EffectiveConnect {
  role: string;
  datname: string;
}

/** Tenant roles that can still connect to a database that is not their own project's. */
export function foreignConnects(
  effective: readonly EffectiveConnect[],
  projects: readonly TenantProjectRoles[],
): EffectiveConnect[] {
  const ownDbs = new Map<string, Set<string>>();
  for (const p of projects) {
    for (const r of p.roles) {
      if (!r) continue;
      const set = ownDbs.get(r) ?? new Set<string>();
      set.add(p.dbName);
      ownDbs.set(r, set);
    }
  }
  return effective.filter((e) => ownDbs.has(e.role) && !ownDbs.get(e.role)!.has(e.datname));
}
