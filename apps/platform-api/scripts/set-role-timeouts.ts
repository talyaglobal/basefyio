/* eslint-disable no-console */
/**
 * Writes statement_timeout = 60s and idle_in_transaction_session_timeout = 5min on the login
 * roles (owner and read-only companion) of existing projects (#450). New projects get them at
 * creation. A setting a role already has, whatever its value, is left alone.
 *
 * Planned run, not part of a deploy: an app with statements longer than a minute would start
 * failing, so announce it first.
 *
 * Usage (from apps/platform-api, with the API's env):
 *   npx ts-node --transpile-only scripts/set-role-timeouts.ts            # dry run (default)
 *   npx ts-node --transpile-only scripts/set-role-timeouts.ts --apply
 *
 * Env: DATABASE_URL (control plane), POSTGRES_HOST/PORT/USER/PASSWORD (shared cluster admin).
 * Dedicated-host projects are listed and left alone. Idempotent.
 */
import { PrismaClient } from '@prisma/client';
import { Pool } from 'pg';
import { missingRoleTimeouts, ROLE_SETTINGS_SQL, roleTimeoutStatements } from '../src/modules/projects/role-timeouts';

async function main() {
  const apply = process.argv.includes('--apply');
  const host = process.env.POSTGRES_HOST || 'localhost';
  const port = Number(process.env.POSTGRES_PORT || 5432);
  const prisma = new PrismaClient();
  const counts = { missing: 0, set: 0, done: 0, absent: 0, skipped: 0, failed: 0 };
  // Role settings are cluster-wide: one connection to the shared cluster is enough.
  const pool = new Pool({
    host,
    port,
    user: process.env.POSTGRES_USER || 'basefyio',
    password: process.env.POSTGRES_PASSWORD || '',
    database: 'postgres',
    max: 1,
    connectionTimeoutMillis: 5_000,
    statement_timeout: 30_000,
  });

  try {
    const projects = await prisma.project.findMany({
      where: { status: { not: 'DELETED' } },
      select: { slug: true, dbUser: true, dbReadonlyUser: true, dbHost: true, dbPort: true },
    });
    for (const project of projects) {
      if (project.dbHost !== host || Number(project.dbPort) !== port) {
        counts.skipped += 1;
        console.log(`skip ${project.slug}: not on the shared cluster`);
        continue;
      }
      for (const role of [project.dbUser, project.dbReadonlyUser].filter((r): r is string => !!r)) {
        try {
          const res = await pool.query(ROLE_SETTINGS_SQL, [role]);
          if (!res.rowCount) {
            counts.absent += 1;
            console.log(`absent ${project.slug}: role ${role} does not exist`);
            continue;
          }
          const missing = missingRoleTimeouts(res.rows[0].setconfig);
          if (!missing.length) {
            counts.done += 1;
            continue;
          }
          counts.missing += 1;
          const names = missing.map((m) => m.name).join(', ');
          if (!apply) {
            console.log(`missing ${project.slug} ${role}: ${names}`);
            continue;
          }
          for (const sql of roleTimeoutStatements(role, missing)) await pool.query(sql);
          const after = await pool.query(ROLE_SETTINGS_SQL, [role]);
          if (missingRoleTimeouts(after.rows[0]?.setconfig).length) throw new Error('settings not visible after ALTER ROLE');
          counts.set += 1;
          console.log(`set ${project.slug} ${role}: ${names}`);
        } catch (err: any) {
          counts.failed += 1;
          console.error(`failed ${project.slug} ${role}: ${err.message}`);
        }
      }
    }
  } finally {
    await pool.end().catch(() => undefined);
    await prisma.$disconnect();
  }

  console.log(JSON.stringify({ apply, ...counts }));
  if (counts.failed) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
