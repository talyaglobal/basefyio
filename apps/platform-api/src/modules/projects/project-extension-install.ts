import { Client } from 'pg';
import { platformPgSsl } from '../../common/pg/pg-ssl';
import { adminLoginFromEnv } from './backups/dump-login';
import { DedicatedAdminRecord, projectAdminLogin } from './admin-login';
import { ALLOWED_EXTENSIONS } from './project-database.service';
import { LOCK_STATEMENT_STATS_SQL } from './statement-stats-access';
import { restrictSqlExecFunctionsSql } from './restrict-sql-exec';

export interface ExtensionInstallResult {
  /** Names that are not on the platform's allowlist: never created. */
  unsupported: string[];
  /** One sentence per allowlisted extension that could not be created. */
  problems: string[];
}

/**
 * Creates allowlisted extensions in a project database through the platform admin login (CREATE
 * EXTENSION needs a superuser, the project role cannot), like the Extensions page does. Names outside
 * `ALLOWED_EXTENSIONS` are never run: the names come from an uploaded dump or a parent database.
 * Only works when the database lives on the cluster the admin login reaches.
 */
export async function installAllowedExtensions(
  target: {
    dbHost?: string | null; dbPort?: number | null; dbName: string; dbUser?: string | null;
    infrastructure?: DedicatedAdminRecord | null;
  },
  names: string[],
): Promise<ExtensionInstallResult> {
  const unique = [...new Set(names)];
  const wanted = unique.filter((n) => ALLOWED_EXTENSIONS.has(n));
  const unsupported = unique.filter((n) => !ALLOWED_EXTENSIONS.has(n));
  const problems: string[] = [];
  if (wanted.length === 0) return { unsupported, problems };
  // The platform admin on the shared cluster; a dedicated instance's own admin when the caller loaded it.
  const admin = projectAdminLogin(target, adminLoginFromEnv());
  const host = target.dbHost || 'postgres';
  const port = Number(target.dbPort || 5432);
  if (!admin) {
    problems.push(`extensions (${wanted.join(', ')}) need the platform admin login, which does not reach this database`);
    return { unsupported, problems };
  }
  const client = new Client({
    host,
    ssl: platformPgSsl(host),
    port,
    user: admin.user,
    password: admin.password,
    database: target.dbName,
    connectionTimeoutMillis: 10_000,
  });
  try {
    await client.connect();
    for (const name of wanted) {
      try {
        await client.query(`CREATE EXTENSION IF NOT EXISTS "${name}"`);
        // pg_stat_statements opens itself to PUBLIC; close it again (#408).
        if (name === 'pg_stat_statements') await client.query(LOCK_STATEMENT_STATS_SQL);
        // tablefunc's crosstab()/connectby() run query text: only the owner and service_role keep them (N1).
        if (name === 'tablefunc' && target.dbUser) await client.query(restrictSqlExecFunctionsSql(target.dbUser));
      } catch (err: any) {
        problems.push(`extension "${name}" could not be created (${String(err?.message ?? err).slice(0, 120)})`);
      }
    }
  } catch (err: any) {
    problems.push(`extensions (${wanted.join(', ')}) could not be created: ${String(err?.message ?? err).slice(0, 120)}`);
  } finally {
    await client.end().catch(() => undefined);
  }
  return { unsupported, problems };
}
