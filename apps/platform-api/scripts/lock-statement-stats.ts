/* eslint-disable no-console */
/**
 * Closes pg_stat_statements in existing project databases to anon / authenticated /
 * service_role and PUBLIC (#408). New and re-bootstrapped databases are handled by the API.
 *
 * Usage (from apps/platform-api, with the API's env):
 *   npx ts-node --transpile-only scripts/lock-statement-stats.ts            # dry run (default)
 *   npx ts-node --transpile-only scripts/lock-statement-stats.ts --apply
 *
 * Env: DATABASE_URL (control plane), POSTGRES_HOST/PORT/USER/PASSWORD (shared cluster admin).
 * Dedicated-host projects are listed and left alone. Idempotent.
 */
import { PrismaClient } from '@prisma/client';
import { Pool } from 'pg';
import { LOCK_STATEMENT_STATS_SQL } from '../src/modules/projects/statement-stats-access';

const OPEN_SQL = `
SELECT 1
  FROM pg_extension e
  JOIN pg_depend d ON d.refclassid = 'pg_extension'::regclass AND d.refobjid = e.oid
                  AND d.classid = 'pg_class'::regclass AND d.deptype = 'e'
  JOIN pg_roles r ON r.rolname IN ('anon', 'authenticated', 'service_role')
 WHERE e.extname = 'pg_stat_statements' AND has_table_privilege(r.oid, d.objid, 'SELECT')
 LIMIT 1`;

async function main() {
  const apply = process.argv.includes('--apply');
  const host = process.env.POSTGRES_HOST || 'localhost';
  const port = Number(process.env.POSTGRES_PORT || 5432);
  const prisma = new PrismaClient();
  const counts = { open: 0, locked: 0, closed: 0, skipped: 0, failed: 0 };

  try {
    const projects = await prisma.project.findMany({ select: { dbName: true, dbHost: true, dbPort: true } });
    for (const project of projects) {
      if (project.dbHost !== host || Number(project.dbPort) !== port) {
        counts.skipped += 1;
        console.log(`skip ${project.dbName}: not on the shared cluster`);
        continue;
      }
      const pool = new Pool({
        host,
        port,
        user: process.env.POSTGRES_USER || 'basefyio',
        password: process.env.POSTGRES_PASSWORD || '',
        database: project.dbName,
        max: 1,
        connectionTimeoutMillis: 5_000,
        statement_timeout: 30_000,
      });
      try {
        if (!(await pool.query(OPEN_SQL)).rowCount) {
          counts.closed += 1;
          continue;
        }
        counts.open += 1;
        if (!apply) {
          console.log(`open ${project.dbName}`);
          continue;
        }
        await pool.query(LOCK_STATEMENT_STATS_SQL);
        if ((await pool.query(OPEN_SQL)).rowCount) throw new Error('still readable after the revoke');
        counts.locked += 1;
        console.log(`locked ${project.dbName}`);
      } catch (err: any) {
        counts.failed += 1;
        console.error(`failed ${project.dbName}: ${err.message}`);
      } finally {
        await pool.end().catch(() => undefined);
      }
    }
  } finally {
    await prisma.$disconnect();
  }

  console.log(JSON.stringify({ apply, ...counts }));
  if (counts.failed) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
