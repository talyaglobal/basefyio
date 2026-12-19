/**
 * The admin login for one project's database: the platform's own on the shared cluster, the
 * dedicated instance's (recorded in `project_infrastructure` at provisioning) on a dedicated host,
 * or null when neither applies. Pure, so every caller decides the same way. The same rule as
 * ProjectProvisioningService.resolveAdminTarget, which throws instead of answering null.
 */
export interface SharedAdminLogin {
  host: string;
  port: number;
  user: string;
  password: string;
}

export interface DedicatedAdminRecord {
  pgAdminUser?: string | null;
  pgAdminPassword?: string | null;
}

export interface ProjectHostRef {
  dbHost?: string | null;
  dbPort?: number | null;
  infrastructure?: DedicatedAdminRecord | null;
}

export function projectAdminLogin(project: ProjectHostRef, shared: SharedAdminLogin | null): SharedAdminLogin | null {
  const host = project.dbHost || 'postgres';
  const port = Number(project.dbPort || 5432);
  if (shared && shared.user && host === shared.host && port === Number(shared.port)) return { ...shared, host, port };
  const infra = project.infrastructure;
  if (infra?.pgAdminUser && infra?.pgAdminPassword) {
    return { host, port, user: infra.pgAdminUser, password: infra.pgAdminPassword };
  }
  return null;
}

/** What to `include` so a project row carries its dedicated admin login (null on the shared cluster). */
export const DEDICATED_ADMIN_SELECT = { select: { pgAdminUser: true, pgAdminPassword: true } } as const;
