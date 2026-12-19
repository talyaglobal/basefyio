/**
 * Which login a backup `pg_dump` of a project database runs as.
 *
 * pg_dump turns row security off and refuses to read any table whose policies
 * would still apply to it. A table with FORCE ROW LEVEL SECURITY applies its
 * policies to the owning role too, so a dump taken as the project's own role
 * fails on such a table ("query would be affected by row-level security
 * policy"). `--enable-row-security` is not an option: it silently leaves out
 * every row a policy hides, and a backup must be complete or fail loudly.
 *
 * So a project that lives on the shared cluster is dumped with the platform's
 * admin login (`database.*`, a superuser), which row security never applies
 * to. `--no-owner` keeps owners out of the output; the grants are kept (#318)
 * and mapped onto the restoring project's roles (archive-restore-sql.ts).
 * A project on a dedicated host is dumped with that instance's admin login when
 * the caller loaded it (`infrastructure`, see admin-login.ts): the spike of
 * 2026-12-02 showed a dump as the project's role failing on tables owned by
 * `postgres`. Without a recorded admin login it keeps its own login, as before.
 */
import { DedicatedAdminRecord, projectAdminLogin } from '../admin-login';

export interface AdminLogin {
  host: string;
  port: number;
  user: string;
  password: string;
}

export interface DumpLogin {
  host: string;
  port: number;
  user: string;
  password: string;
  /** True when the platform admin login is used (row security cannot apply). */
  admin: boolean;
}

/** The platform admin login, read the same way configuration.ts reads `database.*`. */
export function adminLoginFromEnv(env: NodeJS.ProcessEnv = process.env): AdminLogin {
  return {
    host: env.POSTGRES_HOST || 'localhost',
    port: parseInt(env.POSTGRES_PORT || '5432', 10),
    user: env.POSTGRES_USER || 'kolaybase',
    password: env.POSTGRES_PASSWORD || 'kolaybase_secret',
  };
}

export function resolveDumpLogin(
  project: {
    dbHost: string | null;
    dbPort: number | null;
    dbUser: string;
    dbPassword: string | null;
    infrastructure?: DedicatedAdminRecord | null;
  },
  admin: AdminLogin | null,
): DumpLogin {
  const host = project.dbHost || 'postgres';
  const port = Number(project.dbPort || 5432);
  const login = projectAdminLogin(project, admin);
  if (login) return { host, port, user: login.user, password: login.password, admin: true };
  return { host, port, user: project.dbUser, password: project.dbPassword || '', admin: false };
}

/**
 * A short, secret-free reason for a failed pg_dump: the tail of its stderr
 * (where the real error is), not the echoed command line that `execFile`
 * puts first in `err.message`.
 */
export function dumpFailureReason(err: any, secrets: Array<string | null | undefined> = [], max = 300): string {
  const stderr = String(err?.stderr ?? '').trim();
  let text = stderr || String(err?.message ?? 'unknown error').trim();
  for (const s of secrets) {
    if (s && s.length >= 3) text = text.split(s).join('***');
  }
  text = text.replace(/\s+/g, ' ').trim();
  return text.length > max ? `…${text.slice(-max)}` : text;
}
