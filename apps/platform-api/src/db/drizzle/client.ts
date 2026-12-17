/**
 * Drizzle client for the new tables.
 *
 * Uses the SAME Postgres instance and DATABASE_URL as Prisma (one database, two
 * ORMs during the transition). A single shared `pg` Pool is created lazily so the
 * NestJS provider can inject one connection without competing with Prisma's pool
 * for the existing tables.
 */
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema';
import { platformPgConnectionString } from '../../common/pg/pg-ssl';

export type DrizzleDb = NodePgDatabase<typeof schema>;

let pool: Pool | null = null;

export function createDrizzle(databaseUrl: string): DrizzleDb {
  if (!pool) {
    // An sslmode in DATABASE_URL still applies unless the host is ours and POSTGRES_TLS_MODE is on.
    const { connectionString, ssl } = platformPgConnectionString(databaseUrl);
    pool = new Pool({ connectionString, ssl, max: 5 });
  }
  return drizzle(pool, { schema });
}

export { schema };
