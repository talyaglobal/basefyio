/**
 * Helpers for the pg-backed migration specs (MIGRATION_PG_TEST_URL). Named *-spec.ts so the build leaves it out and
 * jest does not run it as a suite.
 */
import { Pool } from 'pg';
import { CollectionService } from '../../projects/collection.service';

export async function freshDatabase(adminUrl: string, name: string): Promise<{ url: string; pool: Pool; drop: () => Promise<void> }> {
  const admin = new Pool({ connectionString: adminUrl, max: 1 });
  // Dropping a database with FORCE ends every connection still open on it; a pool without an error listener turns
  // that into an unhandled error and fails the whole suite.
  admin.on('error', () => undefined);
  await admin.query(`DROP DATABASE IF EXISTS ${name}`);
  await admin.query(`CREATE DATABASE ${name}`);
  for (const role of ['anon', 'authenticated', 'service_role']) {
    await admin.query(`DO $$ BEGIN CREATE ROLE ${role} NOLOGIN; EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END $$`);
  }
  const u = new URL(adminUrl);
  u.pathname = `/${name}`;
  const pool = new Pool({ connectionString: u.toString(), max: 4 });
  pool.on('error', () => undefined);
  return {
    url: u.toString(),
    pool,
    drop: async () => {
      await pool.end();
      await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await admin.end();
    },
  };
}

/** CollectionService reading the test database: the query the REST collection API and the SDK use. */
export function collectionsOn(dbUrl: string): CollectionService {
  const u = new URL(dbUrl);
  const project = {
    id: 'p1',
    teamId: 't1',
    dbHost: u.hostname,
    dbPort: Number(u.port || 5432),
    dbUser: decodeURIComponent(u.username),
    dbPassword: decodeURIComponent(u.password),
    dbName: u.pathname.slice(1),
  };
  const prisma = { project: { findFirst: async () => project }, teamMember: { findUnique: async () => ({ id: 'm' }) } } as any;
  return new CollectionService(prisma, {} as any, { publishChange: () => undefined } as any);
}
