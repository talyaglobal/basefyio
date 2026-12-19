import { createReadStream, createWriteStream } from 'fs';
import { createInterface } from 'readline';
import { once } from 'events';
import { readonlyRoleNameFor } from '../project-readonly-role.service';
import { DumpStatementSplitter, readDumpLines } from './dump-replay';

/**
 * How a project archive's `database/dump.sql` is replayed into a project (#318, #299).
 *
 * Since #318 the export keeps table privileges (`pg_dump` without `--no-acl`), so a
 * table the owner closed to the API stays closed after a restore. The grants in the
 * dump name the roles of the project that was dumped, so before the replay:
 *
 * - `GRANT` / `REVOKE` lines (only inside pg_dump's `Type: ACL` sections) are rewritten:
 *   the source project's owner and read-only roles become the target's; the API roles
 *   (`anon`, `authenticated`, `service_role`) and `PUBLIC` are kept; a line naming any
 *   other role is commented out, so a restore can never grant another tenant's role
 *   access to this database.
 * - `ALTER DEFAULT PRIVILEGES` lines (`Type: DEFAULT ACL`) are commented out: the
 *   project's own Settings → Data access decides them, and they are re-applied after
 *   the replay.
 *
 * During the replay the automatic `anon` / `authenticated` default grants are taken
 * away, so restored tables get exactly the grants in the dump instead of the defaults
 * of the target project. An older archive (dumped with `--no-acl`) carries no grants
 * at all; it keeps the previous behaviour (the project's defaults apply).
 */

export const API_ROLES = ['anon', 'authenticated', 'service_role'];

const IDENT_RE = /^[a-z0-9_]+$/;

function assertIdent(name: string, what: string): string {
  if (!IDENT_RE.test(name)) throw new Error(`Invalid ${what} identifier`);
  return name;
}

export interface AclRewriteOptions {
  /** Owner role of the project the dump was taken from (`project.json` → dbUser). */
  sourceOwner?: string | null;
  /** Owner role of the project being restored into (unused with `stripAll`). */
  targetOwner: string;
  /** Drop every ACL statement instead of mapping it (the restore drill only checks data). */
  stripAll?: boolean;
}

export interface AclRewriteStats {
  /** ACL statements kept (after role mapping). */
  kept: number;
  /** ACL statements commented out because they named a role outside the project. */
  dropped: number;
  /** ALTER DEFAULT PRIVILEGES statements left to the project's own settings. */
  defaultAclSkipped: number;
}

/** pg_dump's section header: `-- Name: TABLE t; Type: ACL; Schema: public; Owner: -`. */
const SECTION_HEADER = /^-- Name: .*; Type: ([A-Z ]+); Schema: /;

function unquote(role: string): string {
  const t = role.trim();
  if (t.startsWith('"') && t.endsWith('"')) return t.slice(1, -1).replace(/""/g, '"');
  return t;
}

/** The grantee list of one GRANT / REVOKE statement as pg_dump writes it. */
function granteeClause(line: string): { start: number; end: number } | null {
  const grant = /^GRANT\b/i.test(line);
  const revoke = /^REVOKE\b/i.test(line);
  if (!grant && !revoke) return null;
  const kw = grant ? / TO /i : / FROM /i;
  // The last TO / FROM: object names may contain the word inside quotes.
  let idx = -1;
  const re = new RegExp(kw.source, 'gi');
  for (let m = re.exec(line); m; m = re.exec(line)) idx = m.index + m[0].length;
  if (idx < 0) return null;
  let end = line.lastIndexOf(';');
  if (end < idx) end = line.length;
  const tail = line.slice(idx, end);
  const opt = tail.search(/ WITH GRANT OPTION| GRANTED BY | CASCADE| RESTRICT/i);
  if (opt >= 0) end = idx + opt;
  return { start: idx, end };
}

/**
 * Stateful, line by line, so a multi-gigabyte dump never has to sit in memory.
 * Only lines inside an ACL section are touched; function bodies are never rewritten.
 */
export class DumpAclRewriter {
  readonly stats: AclRewriteStats = { kept: 0, dropped: 0, defaultAclSkipped: 0 };
  private section: string | null = null;
  private readonly map = new Map<string, string>();
  private readonly allowed: Set<string>;

  constructor(private readonly opts: AclRewriteOptions) {
    const target = opts.stripAll ? 'basefyio_restore_drill' : assertIdent(opts.targetOwner, 'target owner');
    const targetRo = readonlyRoleNameFor(target);
    this.allowed = new Set([...API_ROLES, 'PUBLIC', 'public', target, targetRo]);
    if (opts.sourceOwner && IDENT_RE.test(opts.sourceOwner)) {
      this.map.set(opts.sourceOwner, target);
      this.map.set(readonlyRoleNameFor(opts.sourceOwner), targetRo);
    }
  }

  line(raw: string): string {
    const header = SECTION_HEADER.exec(raw);
    if (header) {
      this.section = header[1].trim();
      return raw;
    }
    if (this.section === 'DEFAULT ACL') {
      if (/^ALTER DEFAULT PRIVILEGES\b/i.test(raw)) {
        this.stats.defaultAclSkipped++;
        return `-- [basefyio restore: default privileges follow Settings → Data access] ${raw}`;
      }
      return raw;
    }
    if (this.section !== 'ACL') return raw;
    const clause = granteeClause(raw);
    if (!clause) return raw;
    if (this.opts.stripAll) {
      this.stats.dropped++;
      return `-- [basefyio restore: privileges not replayed] ${raw}`;
    }
    const grantees = raw.slice(clause.start, clause.end).split(',');
    const mapped: string[] = [];
    for (const g of grantees) {
      const name = unquote(g);
      const to = this.map.get(name) ?? name;
      if (!this.allowed.has(to)) {
        this.stats.dropped++;
        return `-- [basefyio restore: role outside this project] ${raw}`;
      }
      mapped.push(to === 'PUBLIC' || to === 'public' ? 'PUBLIC' : `"${to}"`);
    }
    this.stats.kept++;
    return raw.slice(0, clause.start) + mapped.join(', ') + raw.slice(clause.end);
  }
}

/** Rewrite a whole dump held in memory (tests and small dumps). */
export function rewriteDumpAcl(sql: string, opts: AclRewriteOptions): { sql: string; stats: AclRewriteStats } {
  const r = new DumpAclRewriter(opts);
  const out = sql.split('\n').map((l) => r.line(l)).join('\n');
  return { sql: out, stats: r.stats };
}

/**
 * True when the dump carries privileges: an export made after #318 says so in its
 * manifest; otherwise a pg_dump ACL section anywhere in the file decides.
 */
export function dumpCarriesAcl(manifest: { databaseAcl?: unknown } | null | undefined, scannedHasAcl = false): boolean {
  return (!!manifest && manifest.databaseAcl === true) || scannedHasAcl;
}

/** Relations a dump creates, written the way `format('%I.%I')` writes them. */
export function relationsInDump(sql: string): string[] {
  const out = new Set<string>();
  const re = /^CREATE (?:UNLOGGED |FOREIGN )?(?:TABLE|VIEW|MATERIALIZED VIEW|SEQUENCE) ((?:"(?:[^"]|"")+"|[A-Za-z0-9_$]+)\.(?:"(?:[^"]|"")+"|[A-Za-z0-9_$]+))/gm;
  for (let m = re.exec(sql); m; m = re.exec(sql)) out.add(m[1]);
  return [...out];
}

/** Schemas the platform owns in every project database; an overwrite never empties them. */
export const PLATFORM_SCHEMAS = [
  'storage',
  'auth',
  'realtime',
  'basefyio_internal',
  'extensions',
  'graphql',
  'graphql_public',
  'pgbouncer',
  'vault',
  'cron',
  'information_schema',
  'pg_catalog',
  'pg_toast',
];

function sqlLiteral(s: string): string {
  return `'${s.replace(/'/g, "''")}'`;
}

/**
 * Overwrite (#299): drop the tables, views and sequences the restoring role owns that
 * the backup does not have, so the project returns to the backup instead of the
 * backup merged over today's schema. One DO block: all or nothing. Platform schemas
 * and objects owned by anyone else are never touched. Sequences owned by a column go
 * with their table.
 */
export function renderDropExtraRelationsSql(keep: string[]): string {
  const keepArr = keep.length ? `ARRAY[${keep.map(sqlLiteral).join(', ')}]::text[]` : `ARRAY[]::text[]`;
  const skipSchemas = `ARRAY[${PLATFORM_SCHEMAS.map(sqlLiteral).join(', ')}]::text[]`;
  return `DO $bf_overwrite$
DECLARE
  r record;
  keep text[] := ${keepArr};
BEGIN
  FOR r IN
    SELECT c.relkind, format('%I.%I', n.nspname, c.relname) AS qname
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind IN ('r', 'p', 'v', 'm', 'S')
      AND pg_get_userbyid(c.relowner) = current_user
      AND n.nspname <> ALL (${skipSchemas})
      AND n.nspname NOT LIKE 'pg\\_%'
      AND NOT c.relispartition
      AND NOT EXISTS (
        SELECT 1 FROM pg_depend d
        WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype IN ('a', 'i', 'e')
      )
    ORDER BY CASE c.relkind WHEN 'v' THEN 0 WHEN 'm' THEN 1 WHEN 'S' THEN 3 ELSE 2 END
  LOOP
    CONTINUE WHEN r.qname = ANY (keep);
    EXECUTE format('DROP %s IF EXISTS %s CASCADE',
      CASE r.relkind WHEN 'v' THEN 'VIEW' WHEN 'm' THEN 'MATERIALIZED VIEW' WHEN 'S' THEN 'SEQUENCE' ELSE 'TABLE' END,
      r.qname);
  END LOOP;
END
$bf_overwrite$;`;
}

/** Before the replay: new tables get no automatic anon / authenticated grants. */
export function renderRestorePreamble(owner: string): string {
  assertIdent(owner, 'owner');
  return [
    `ALTER DEFAULT PRIVILEGES FOR ROLE "${owner}" IN SCHEMA public
  REVOKE SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON TABLES FROM anon, authenticated;`,
    `ALTER DEFAULT PRIVILEGES FOR ROLE "${owner}" IN SCHEMA public
  REVOKE USAGE, SELECT, UPDATE ON SEQUENCES FROM anon, authenticated;`,
  ].join('\n');
}

/**
 * The psql argument list of the backup drill (`backup-verification.service.ts`), which
 * replays the platform's own nightly dumps into a throwaway database. Credentials only
 * through the environment ({@link minimalPgEnv}). `-X`: no psqlrc. `ON_ERROR_STOP=0`:
 * the drill counts errors instead of stopping. An uploaded archive is never given to
 * psql: see `dump-replay.ts`.
 */
export function buildRestorePsqlArgs(conn: { host: string; port: number; user: string; dbName: string }, file: string): string[] {
  return [
    '-X',
    '--host', conn.host,
    '--port', String(conn.port),
    '--username', conn.user,
    '--dbname', conn.dbName,
    '--no-password',
    '-v', 'ON_ERROR_STOP=0',
    '--file', file,
  ];
}

/**
 * The environment of a psql child: only what libpq needs. Never `...process.env`,
 * which holds the platform's secrets (Keycloak admin, payment keys, the platform database).
 */
export function minimalPgEnv(password: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin',
    PGPASSWORD: password,
    PGCONNECT_TIMEOUT: '10',
  };
  for (const k of ['PGSSLMODE', 'PGSSLROOTCERT', 'LANG', 'LC_ALL', 'TZ']) {
    const v = process.env[k];
    if (v) env[k] = v;
  }
  return { ...env, ...extra };
}

/**
 * The pg_dump argument list of a project export. Privileges are kept (#318): no
 * `--no-acl`. Owners are not (`--no-owner`): the restoring role owns what it creates.
 */
export function buildExportDumpArgs(login: { host: string; port: number; user: string }, dbName: string, outputPath: string): string[] {
  return [
    '--host', login.host,
    '--port', String(login.port),
    '--username', login.user,
    '--dbname', dbName,
    '--format=plain',
    '--no-owner',
    // A superuser would also dump subscriptions, which the project role can
    // neither read nor recreate on restore; the project-role dump never had them.
    '--no-subscriptions',
    // The platform's Realtime publications (bf_realtime*) belong to the source database only.
    '--no-publications',
    '--clean',
    '--if-exists',
    '-f', outputPath,
  ];
}

/**
 * Stream `dumpPath` through the ACL rewriter into `outPath`, with `before` written
 * first and `after` last, for psql (the backup drill only). psql meta-command lines
 * between statements are dropped, COPY data is passed on unchanged, and a dump with
 * a backslash anywhere else outside quotes, or with a COPY that does not read from
 * stdin (a server-side file or program), is refused: pg_dump never writes either.
 * Returns what the rewriter did and the relations created.
 */
export async function writeRestoreScript(
  dumpPath: string,
  outPath: string,
  opts: AclRewriteOptions & { before?: string[]; after?: string[] },
): Promise<{ stats: AclRewriteStats; relations: string[]; metaCommandsDropped: number }> {
  const rewriter = new DumpAclRewriter(opts);
  const splitter = new DumpStatementSplitter();
  const relations = new Set<string>();
  let metaCommandsDropped = 0;
  const out = createWriteStream(outPath, { encoding: 'utf8' });
  const write = async (s: string) => {
    if (!out.write(s)) await once(out, 'drain');
  };
  try {
    for (const b of opts.before ?? []) await write(`${b}\n`);
    for await (const raw of readDumpLines(dumpPath)) {
      const data = splitter.inCopyData;
      const line = data ? raw : rewriter.line(raw);
      const events = splitter.push(line);
      if (!data && events.length === 1 && events[0].kind === 'meta') {
        metaCommandsDropped++;
        continue;
      }
      if (splitter.strayBackslashes > 0) {
        throw new Error('the dump has a psql command inside a statement and was not replayed');
      }
      if (splitter.serverCopies > 0) {
        throw new Error('the dump has a COPY that does not read from stdin and was not replayed');
      }
      if (!data) for (const r of relationsInDump(line)) relations.add(r);
      await write(`${line}\n`);
    }
    for (const a of opts.after ?? []) await write(`${a}\n`);
  } finally {
    out.end();
    await once(out, 'close').catch(() => undefined);
  }
  return { stats: rewriter.stats, relations: [...relations], metaCommandsDropped };
}

/** Extension names a dump creates (`CREATE EXTENSION [IF NOT EXISTS] name`), without plpgsql. */
export function extensionsInDump(line: string): string[] {
  const m = /^CREATE EXTENSION (?:IF NOT EXISTS )?(?:"((?:[^"]|"")+)"|([A-Za-z0-9_$-]+))/i.exec(line);
  if (!m) return [];
  const name = (m[1] ? m[1].replace(/""/g, '"') : m[2]).trim();
  return name && name !== 'plpgsql' ? [name] : [];
}

/** One pass over a dump file: the relations and extensions it creates and whether it carries privileges. */
export async function scanDumpFile(
  dumpPath: string,
): Promise<{ relations: string[]; extensions: string[]; hasAcl: boolean }> {
  const relations = new Set<string>();
  const extensions = new Set<string>();
  let hasAcl = false;
  const rl = createInterface({ input: createReadStream(dumpPath, { encoding: 'utf8' }), crlfDelay: Infinity });
  for await (const line of rl) {
    for (const r of relationsInDump(line)) relations.add(r);
    for (const e of extensionsInDump(line)) extensions.add(e);
    if (!hasAcl && line.startsWith('-- Name: ') && /; Type: ACL; /.test(line)) hasAcl = true;
  }
  return { relations: [...relations], extensions: [...extensions], hasAcl };
}
