/**
 * Per-client connection examples for a verified (verify-full) database connection. Pure text, so the facts it
 * states are testable. Every example uses the masked string (`[YOUR-PASSWORD]`), never a credential.
 *
 * What each client was checked against (a real PostgreSQL behind the database gate):
 * - psql/libpq, psycopg, node-postgres and pgx verify the server with `sslmode=verify-full&sslrootcert=<file>`.
 * - postgres.js ignores `sslrootcert`: it needs `ssl: { ca }` with the file's content.
 * - Prisma does not verify the server with that URL: it takes `sslmode=require&sslcert=<file>&sslaccept=strict`.
 * - JDBC (pgjdbc 42.7.15 on Java 21) verifies with `sslmode=verify-full&sslrootcert=<file>`; it rejects another
 *   project's CA and a wrong host name, and accepts the CA's name constraint. `channelBinding=require` fails.
 * - Prisma 5.22 reads a relative `sslcert` path relative to the folder of schema.prisma (`prisma migrate` and the
 *   client at runtime alike), not the working directory.
 */

export type DbTlsMode = 'direct' | 'pooler';

export type DbTlsClientId = 'psql' | 'node-postgres' | 'postgres-js' | 'prisma' | 'psycopg' | 'pgx' | 'jdbc';

export interface DbTlsClient {
  id: DbTlsClientId;
  label: string;
  language: string;
  code: string;
  /** Set when this client needs something the others do not: connectPage.verified.note.<note>, argument {file}. */
  note?: 'psql' | 'postgres-js' | 'prisma' | 'jdbc';
}

interface Parts {
  user: string;
  password: string;
  host: string;
  port: string;
  database: string;
}

/** The pieces of `postgresql://user:password@host:port/database?...`; null when it is not that shape. */
export function parsePostgresUri(uri: string): Parts | null {
  const m = /^postgres(?:ql)?:\/\/([^:@/]*):([^@]*)@([^:/@]+):(\d+)\/([^?]*)(?:\?.*)?$/.exec(uri);
  if (!m) return null;
  return { user: m[1], password: m[2], host: m[3], port: m[4], database: m[5] };
}

/** The Prisma form: `require` plus `sslcert` and `sslaccept=strict`; `verify-full` is not honoured by Prisma. */
export function prismaUri(uri: string, rootCertFile: string): string {
  return `${uri.split('?')[0]}?sslmode=require&sslcert=${rootCertFile}&sslaccept=strict`;
}

export function dbTlsClients(args: { uri: string; mode: DbTlsMode; rootCertFile: string }): DbTlsClient[] {
  const { uri, mode, rootCertFile } = args;
  const p = parsePostgresUri(uri);
  const pooled = mode === 'pooler';
  const envNote = `DATABASE_URL is the string above, and ${rootCertFile} is in the folder you start the app from.`;

  const clients: DbTlsClient[] = [
    {
      id: 'psql',
      label: 'psql',
      language: 'shell',
      code: `psql "${uri}"`,
      note: 'psql',
    },
    {
      id: 'node-postgres',
      label: 'Node.js (node-postgres)', // i18n-lint-disable-line -- a product name
      language: 'javascript',
      code: `import pg from 'pg';

// ${envNote}
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const { rows } = await pool.query('select now()');`,
    },
    {
      id: 'postgres-js',
      label: 'Node.js (postgres.js)', // i18n-lint-disable-line -- a product name
      language: 'javascript',
      code: `import { readFileSync } from 'node:fs';
import postgres from 'postgres';

const sql = postgres(process.env.DATABASE_URL, {
  ssl: { ca: readFileSync('${rootCertFile}', 'utf8') },${pooled ? '\n  prepare: false, // the pooler runs in transaction mode' : ''}
});`,
      note: 'postgres-js',
    },
    {
      id: 'prisma',
      label: 'Prisma', // i18n-lint-disable-line -- a product name
      language: 'prisma',
      code: `# .env — a relative sslcert path is read from the folder of schema.prisma
${pooled ? 'DATABASE_URL' : 'DIRECT_URL'}="${prismaUri(uri, rootCertFile)}"

// prisma/schema.prisma
datasource db {
  provider  = "postgresql"
${pooled ? '  url       = env("DATABASE_URL")' : '  url       = env("DIRECT_URL")'}
}`,
      note: 'prisma',
    },
    {
      id: 'psycopg',
      label: 'Python (psycopg)', // i18n-lint-disable-line -- a product name
      language: 'python',
      code: `import os
import psycopg

# ${envNote}
with psycopg.connect(os.environ["DATABASE_URL"]) as conn:
    print(conn.execute("select now()").fetchone())`,
    },
    {
      id: 'pgx',
      label: 'Go (pgx)', // i18n-lint-disable-line -- a product name
      language: 'go',
      code: `conn, err := pgx.Connect(ctx, os.Getenv("DATABASE_URL"))
if err != nil {
	log.Fatal(err)
}
defer conn.Close(ctx)
// DATABASE_URL is the string above; ${rootCertFile} is in the working directory.`,
    },
    {
      id: 'jdbc',
      label: 'JDBC (Java)', // i18n-lint-disable-line -- a product name
      language: 'java',
      code: `String url = "jdbc:postgresql://${p?.host ?? 'HOST'}:${p?.port ?? 'PORT'}/${p?.database ?? 'DATABASE'}"
    + "?sslmode=verify-full&sslrootcert=${rootCertFile}";
Properties props = new Properties();
props.setProperty("user", "${p?.user ?? 'USER'}");
props.setProperty("password", System.getenv("DB_PASSWORD"));
Connection conn = DriverManager.getConnection(url, props);`,
      note: 'jdbc',
    },
  ];
  return clients;
}
