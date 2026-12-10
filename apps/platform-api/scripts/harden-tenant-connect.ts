/* eslint-disable no-console */
/**
 * Tenant isolation repair for the shared Postgres cluster (#339). Owner-run, never automatic.
 *
 * Reads every CONNECT grant on the cluster and every project's roles, prints what a tenant
 * role can reach that it should not, and, only with --apply, closes it:
 *   - REVOKE CONNECT … FROM PUBLIC on project databases still open to PUBLIC;
 *   - REVOKE CONNECT … FROM <tenant role> on databases that are not that role's project's;
 *   - REVOKE CONNECT … FROM anon / authenticated / service_role anywhere (every tenant is a member);
 *   - then prints every database a tenant role can still really connect to (role membership included);
 *   - with --close-system=db1,db2: GRANT CONNECT to each named database's owner (and to the
 *     roles in --keep=role1,role2), then REVOKE CONNECT … FROM PUBLIC on it.
 * Every statement is idempotent; running it twice changes nothing the second time.
 *
 * Usage (from apps/platform-api, with the API's env):
 *   npx ts-node --transpile-only scripts/harden-tenant-connect.ts                 # dry run (default)
 *   npx ts-node --transpile-only scripts/harden-tenant-connect.ts --apply
 *   npx ts-node --transpile-only scripts/harden-tenant-connect.ts --close-system=keycloak,kolaybase --keep=keycloak --apply
 *
 * Before --close-system: list who connects to each named database
 * (SELECT DISTINCT usename, datname FROM pg_stat_activity) and pass every non-owner service role
 * in --keep, or that service loses its connection on its next reconnect.
 *
 * Env: DATABASE_URL (control plane), POSTGRES_HOST/PORT/USER/PASSWORD (shared cluster admin).
 * Dedicated-host projects are outside this cluster and are not touched.
 */
import { PrismaClient } from '@prisma/client';
import { Pool } from 'pg';
import {
  CONNECT_GRANTS_SQL,
  ConnectGrant,
  EFFECTIVE_CONNECT_SQL,
  EffectiveConnect,
  foreignConnects,
  TenantProjectRoles,
  planTenantConnectHardening,
} from '../src/modules/projects/tenant-connect-hardening';

function listArg(name: string): string[] {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3).split(',').map((s) => s.trim()).filter(Boolean) : [];
}

async function main() {
  const apply = process.argv.includes('--apply');
  const closeSystem = listArg('close-system');
  const keepConnect = listArg('keep');

  const host = process.env.POSTGRES_HOST || 'localhost';
  const port = Number(process.env.POSTGRES_PORT || 5432);
  const prisma = new PrismaClient();
  const pool = new Pool({
    host,
    port,
    user: process.env.POSTGRES_USER || 'basefyio',
    password: process.env.POSTGRES_PASSWORD || '',
    database: 'postgres',
  });

  try {
    const rows = await prisma.$queryRawUnsafe<
      Array<{ db_name: string; db_user: string; db_readonly_user: string | null; db_host: string; db_port: number; extra: string[] | null }>
    >(
      `SELECT p.db_name, p.db_user, p.db_readonly_user, p.db_host, p.db_port,
              ARRAY(SELECT r.role_name FROM project_extra_roles r WHERE r.project_id = p.id) AS extra
       FROM projects p
       WHERE p.status <> 'DELETED'`,
    );
    const projects: TenantProjectRoles[] = rows
      .filter((r) => r.db_host === host && Number(r.db_port) === port)
      .map((r) => ({ dbName: r.db_name, roles: [r.db_user, r.db_readonly_user ?? '', ...(r.extra ?? [])].filter(Boolean) }));
    console.log(`${projects.length} project databases on ${host}:${port} (${rows.length - projects.length} elsewhere, skipped).`);

    const { rows: grants } = await pool.query<ConnectGrant>(CONNECT_GRANTS_SQL);
    const plan = planTenantConnectHardening(grants, projects, { closeSystem, keepConnect });

    for (const f of plan.findings) {
      console.log(`  [${f.fixed ? 'fix ' : 'open'}] ${f.kind} ${f.datname}${f.role ? ` (${f.role})` : ''}`);
    }
    const leftOpen = plan.findings.filter((f) => f.kind === 'system_db_left_open').map((f) => f.datname);
    if (leftOpen.length) {
      console.log(`Platform databases still open to PUBLIC (name them in --close-system to close): ${leftOpen.join(', ')}`);
    }
    console.log(`${plan.statements.length} statement(s):`);
    for (const s of plan.statements) console.log(`  ${s}`);

    // The plan reads grants; this reads what each tenant role can really reach, role
    // membership included, so a path the plan cannot see still shows up.
    const tenantRoles = [...new Set(projects.flatMap((p) => p.roles))];
    const reach = async (label: string) => {
      const { rows: eff } = await pool.query<EffectiveConnect>(EFFECTIVE_CONNECT_SQL, [tenantRoles]);
      const leaks = foreignConnects(eff, projects);
      console.log(`${label}: ${leaks.length} tenant role(s) can connect to a database that is not their project's.`);
      for (const l of leaks.slice(0, 50)) console.log(`  ${l.role} -> ${l.datname}`);
      return leaks.length;
    };
    await reach('Effective CONNECT now');

    if (!apply) {
      console.log('Dry run: nothing changed. Re-run with --apply to execute.');
      return;
    }
    let failed = 0;
    for (const s of plan.statements) {
      try {
        await pool.query(s);
      } catch (err: any) {
        failed++;
        console.error(`  [fail] ${s} → ${err?.message ?? err}`);
      }
    }
    console.log(`Applied ${plan.statements.length - failed}/${plan.statements.length}.`);
    if (failed) process.exitCode = 1;
    // template1 and other platform databases stay reachable until named in --close-system.
    if ((await reach('Effective CONNECT after apply')) > 0) process.exitCode = 1;
  } finally {
    await pool.end();
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
