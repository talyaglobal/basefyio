import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { Client } from 'pg';
import { platformPgConnectionString } from '../../common/pg/pg-ssl';

/**
 * Indexes on `audit_logs` that are built after start-up instead of in a migration.
 *
 * The table can hold tens of millions of rows. A plain CREATE INDEX blocks every write for the
 * whole build, and CREATE INDEX CONCURRENTLY (which does not) cannot run inside a migration
 * transaction and takes minutes, while migrations run before the API starts and would hold
 * up start-up and health checks. So the build runs here, in the background, after start-up.
 *
 * The names match Prisma's default names for the `@@index` lines in schema.prisma, so the
 * schema and the database agree once the build is done.
 */
export const AUDIT_LOG_BACKGROUND_INDEXES: ReadonlyArray<{ name: string; columns: string }> = [
  // Severity filter, newest first (#382): without it a rare severity walks the whole
  // created_at index to fill one page.
  { name: 'audit_logs_severity_created_at_idx', columns: '"severity", "created_at" DESC' },
];

/** Distinct from the migrate script's lock ("bfym") and Prisma's own. */
export const AUDIT_INDEX_LOCK_KEY = 0x62_66_79_69; // "bfyi"

export interface IndexBuildClient {
  query(sql: string, params?: unknown[]): Promise<{ rows: any[] }>;
}

const quoteIdent = (s: string) => `"${s.replace(/"/g, '""')}"`;

/**
 * Build any missing index with CREATE INDEX CONCURRENTLY: writes go on during the build.
 * One replica builds (advisory lock); a build already running elsewhere is left alone; an
 * INVALID index left by an interrupted build (pod stopped mid-build) is dropped and rebuilt.
 * Returns the names of the indexes it built.
 */
export async function ensureAuditLogIndexes(
  client: IndexBuildClient,
  schema: string,
  log: (msg: string) => void = () => {},
): Promise<string[]> {
  const built: string[] = [];
  // Session settings on a connection of our own: no timeout cuts the build short.
  await client.query('SET statement_timeout = 0');
  const lock = await client.query('SELECT pg_try_advisory_lock($1) AS ok', [AUDIT_INDEX_LOCK_KEY]);
  if (!lock.rows[0]?.ok) {
    log('another replica is checking the audit_logs indexes; skipping');
    return built;
  }
  try {
    for (const idx of AUDIT_LOG_BACKGROUND_INDEXES) {
      const existing = await client.query(
        `SELECT c.oid::bigint AS oid, i.indisvalid AS valid,
                EXISTS (SELECT 1 FROM pg_stat_progress_create_index p WHERE p.index_relid = c.oid) AS building
           FROM pg_class c
           JOIN pg_namespace n ON n.oid = c.relnamespace
           JOIN pg_index i ON i.indexrelid = c.oid
          WHERE n.nspname = $1 AND c.relname = $2`,
        [schema, idx.name],
      );
      const row = existing.rows[0];
      if (row?.valid) continue;
      if (row?.building) {
        log(`${idx.name} is being built by another session; leaving it alone`);
        continue;
      }
      const qualified = `${quoteIdent(schema)}.${quoteIdent(idx.name)}`;
      if (row) {
        log(`${idx.name} is INVALID (an earlier build was interrupted); dropping it to rebuild`);
        await client.query(`DROP INDEX CONCURRENTLY IF EXISTS ${qualified}`);
      }
      log(`building ${idx.name} concurrently (writes continue during the build)`);
      const started = Date.now();
      await client.query(
        `CREATE INDEX CONCURRENTLY IF NOT EXISTS ${quoteIdent(idx.name)} ON ${quoteIdent(schema)}."audit_logs" (${idx.columns})`,
      );
      log(`${idx.name} built in ${Math.round((Date.now() - started) / 1000)} s`);
      built.push(idx.name);
    }
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [AUDIT_INDEX_LOCK_KEY]).catch(() => {});
  }
  return built;
}

/** pg does not understand Prisma's URL options; keep `schema` (default public). */
export function pgConnectionFromPrismaUrl(databaseUrl: string): { connectionString: string; schema: string } {
  const url = new URL(databaseUrl);
  const schema = url.searchParams.get('schema') || 'public';
  for (const key of [...url.searchParams.keys()]) {
    if (!['sslmode', 'application_name'].includes(key)) url.searchParams.delete(key);
  }
  return { connectionString: url.toString(), schema };
}

/**
 * Starts the background build a while after start-up, so it never delays readiness.
 * AUDIT_INDEX_BUILD=off disables it; AUDIT_INDEX_BUILD_DELAY_MS sets the delay (default 60 s).
 */
@Injectable()
export class AuditLogIndexesService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(AuditLogIndexesService.name);
  private timer: NodeJS.Timeout | null = null;
  private client: Client | null = null;

  onApplicationBootstrap() {
    if (process.env.AUDIT_INDEX_BUILD === 'off' || process.env.NODE_ENV === 'test') return;
    if (!process.env.DATABASE_URL) return;
    const raw = Number.parseInt(process.env.AUDIT_INDEX_BUILD_DELAY_MS ?? '', 10);
    const delay = Number.isFinite(raw) && raw >= 0 ? raw : 60_000;
    this.timer = setTimeout(() => void this.run(), delay);
    this.timer.unref();
  }

  async onModuleDestroy() {
    if (this.timer) clearTimeout(this.timer);
    // Closing the session cancels a running build; the next start drops the INVALID leftover.
    await this.client?.end().catch(() => {});
  }

  private async run() {
    const { connectionString: url, schema } = pgConnectionFromPrismaUrl(process.env.DATABASE_URL as string);
    const { connectionString, ssl } = platformPgConnectionString(url);
    const client = new Client({ connectionString, ssl, application_name: 'basefyio-audit-index-build' });
    this.client = client;
    try {
      await client.connect();
      await ensureAuditLogIndexes(client, schema, (m) => this.logger.log(m));
    } catch (err: any) {
      // Never fatal: the list still works (slower) without the index; the next start retries.
      this.logger.warn(`audit_logs index build did not finish: ${err?.message ?? err}`);
    } finally {
      this.client = null;
      await client.end().catch(() => {});
    }
  }
}
