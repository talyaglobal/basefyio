import { execFile, spawn, type ChildProcess, type SpawnOptions } from 'child_process';
import { mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { rootCertificates } from 'tls';
import type { CheckedAddress, SourceTls } from '../net/safe-dial';
import { redactSecrets } from '../redact';
import { TABLE_REF_PATTERN } from '../../projects/migration-table-selection.util';

/**
 * `pg_dump --schema-only` as a child process of this process (plan, finding on `dumpSourceSchema`).
 *
 * The Docker route starts a `postgres:<major>` container through the Engine API. The cluster has no Docker
 * socket (the api pod runs with DOCKER_SOCKET_PATH=/nonexistent/docker.sock), so there every import fell back to
 * tables rebuilt from column types. The api image carries `postgresql16-client`, so the dump can run here.
 *
 * The connection is pinned: `hostaddr` is the address the dialer checked, `host` the name, which libpq then uses
 * only for the certificate check and SNI (it does not resolve it again). TLS is `verify-full` against the system
 * roots plus any CA the source pins; the user's explicit "trust this certificate" gives `require` instead. Never
 * plain. The password goes in the child's environment, never on its command line; the environment is built from
 * scratch so no PG* setting of this process leaks into it.
 */

export interface PgDumpTarget extends CheckedAddress {
  user: string;
  database: string;
}

export interface PgDumpOptions {
  password: string;
  tls?: SourceTls;
  /** The source server's major version; pg_dump refuses a server newer than itself. */
  sourceMajor: number;
  schemas?: string[];
  /**
   * "schema.table" names left out of the dump (the tables a migration was not asked to copy). Exclusion rather
   * than `--table`: with `--table`, pg_dump drops every non-table object (types, functions, extensions) that the
   * kept tables may need.
   */
  excludeTables?: readonly string[];
  /**
   * An exported snapshot (`pg_export_snapshot()`) of a transaction the caller keeps open, so the schema is read at
   * the same moment as the data (`--snapshot`). Only the id format pg_export_snapshot returns is accepted.
   */
  snapshot?: string;
  timeoutMs?: number;
  maxBytes?: number;
  /** The binary (default `pg_dump` on PATH). */
  bin?: string;
  /** For tests. */
  spawnFn?: (cmd: string, args: string[], opts: SpawnOptions) => ChildProcess;
  clientMajor?: () => Promise<number | null>;
}

export interface PgDumpResult {
  sql: string | null;
  reason?: string;
}

const DEFAULT_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_BYTES = 64 * 1024 * 1024;

/** One libpq keyword value, quoted. */
function kv(key: string, value: string | number): string {
  return `${key}='${String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

/** The libpq connection string for a checked target. Carries no password. */
export function pgDumpConnInfo(
  target: PgDumpTarget,
  tls: { sslmode: 'verify-full' | 'require'; sslrootcert?: string },
): string {
  const parts = [
    kv('host', target.host),
    kv('hostaddr', target.address),
    kv('port', target.port),
    kv('user', target.user),
    kv('dbname', target.database),
    kv('sslmode', tls.sslmode),
    kv('connect_timeout', 10),
    kv('application_name', 'basefyio-migration'),
  ];
  if (tls.sslrootcert) parts.push(kv('sslrootcert', tls.sslrootcert));
  return parts.join(' ');
}

/**
 * `--exclude-table` arguments for "schema.table" names. Each name must pass the strict table pattern (throws
 * otherwise); both halves are double quoted so pg_dump matches them literally (no pattern characters, no case
 * folding). Each is one argv entry for a child started without a shell.
 */
export function excludeTableArgs(tables: readonly string[] = []): string[] {
  return tables.map((entry) => {
    if (typeof entry !== 'string' || !TABLE_REF_PATTERN.test(entry)) {
      throw new Error(`"${String(entry).slice(0, 80)}" is not a schema.table name`);
    }
    const dot = entry.indexOf('.');
    const quote = (ident: string) => `"${ident.replace(/"/g, '""')}"`;
    return `--exclude-table=${quote(entry.slice(0, dot))}.${quote(entry.slice(dot + 1))}`;
  });
}

/** `--snapshot=<id>` for an id as pg_export_snapshot returns it (hex groups and dashes); throws on anything else. */
export function snapshotArgs(snapshot: string | undefined): string[] {
  if (snapshot === undefined) return [];
  if (!/^[0-9A-Fa-f]{1,16}(?:-[0-9A-Fa-f]{1,16}){1,3}$/.test(snapshot)) throw new Error('not a snapshot id');
  return [`--snapshot=${snapshot}`];
}

let cachedClientMajor: Promise<number | null> | null = null;

/** The major version of the local pg_dump, or null when there is none. */
export function localPgDumpMajor(bin = 'pg_dump'): Promise<number | null> {
  if (!cachedClientMajor || bin !== 'pg_dump') {
    const probe = new Promise<number | null>((resolve) => {
      execFile(bin, ['--version'], { timeout: 5000, env: { PATH: process.env.PATH ?? '' } }, (err, stdout) => {
        if (err) return resolve(null);
        const m = String(stdout).match(/(\d+)(?:\.\d+)?/);
        resolve(m ? Number(m[1]) : null);
      });
    });
    if (bin !== 'pg_dump') return probe;
    cachedClientMajor = probe;
  }
  return cachedClientMajor;
}

/**
 * Where the child path writes its scratch files (the CA bundle for verify-full): MIGRATION_TMPDIR when set,
 * otherwise the system temp directory as before. The migration worker runs with a read-only root filesystem and a
 * writable volume mounted for this.
 */
export function migrationTmpDir(env: NodeJS.ProcessEnv = process.env): string {
  const dir = String(env.MIGRATION_TMPDIR ?? '').trim();
  return dir || tmpdir();
}

/** MIGRATION_PGDUMP_CHILD: on unless set to off. */
export function pgDumpChildEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return String(env.MIGRATION_PGDUMP_CHILD ?? '').trim().toLowerCase() !== 'off';
}

export async function dumpSchemaWithChild(target: PgDumpTarget, opts: PgDumpOptions): Promise<PgDumpResult> {
  const scrub = (text: string) => redactSecrets(text, [opts.password]).replace(/\s+/g, ' ').trim();
  const clientMajor = await (opts.clientMajor ?? (() => localPgDumpMajor(opts.bin)))();
  if (clientMajor == null) return { sql: null, reason: 'pg_dump is not installed here' };
  if (opts.sourceMajor > clientMajor) {
    return {
      sql: null,
      reason: `the source runs PostgreSQL ${opts.sourceMajor}, newer than the pg_dump ${clientMajor} available here`,
    };
  }

  let dir: string | null = null;
  try {
    let sslrootcert: string | undefined;
    const trust = opts.tls?.trustCertificate === true;
    if (!trust) {
      dir = await mkdtemp(join(migrationTmpDir(), 'pgdump-'));
      sslrootcert = join(dir, 'roots.pem');
      await writeFile(sslrootcert, [...rootCertificates, ...(opts.tls?.ca ?? [])].join('\n'), { mode: 0o600 });
    }
    const conninfo = pgDumpConnInfo(target, { sslmode: trust ? 'require' : 'verify-full', sslrootcert });
    const args = [
      '--schema-only',
      ...(opts.schemas ?? ['public']).map((s) => `--schema=${s}`),
      ...excludeTableArgs(opts.excludeTables),
      ...snapshotArgs(opts.snapshot),
      '--no-owner',
      '--no-privileges',
      '--no-comments',
      `--dbname=${conninfo}`,
    ];
    return await run(opts.bin ?? 'pg_dump', args, opts, scrub);
  } catch (err: any) {
    return { sql: null, reason: `pg_dump could not start: ${scrub(String(err?.message ?? err))}` };
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

function run(bin: string, args: string[], opts: PgDumpOptions, scrub: (t: string) => string): Promise<PgDumpResult> {
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  return new Promise<PgDumpResult>((resolve) => {
    const child = (opts.spawnFn ?? spawn)(bin, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
        PGPASSWORD: opts.password,
        // No password file: HOME is not passed, and libpq would otherwise fall back to the process owner's ~/.pgpass.
        PGPASSFILE: '/dev/null',
        PGCONNECT_TIMEOUT: '10',
        LANG: 'C',
      },
    });
    const out: Buffer[] = [];
    let size = 0;
    let err = '';
    let stopped: string | null = null;
    const timer = setTimeout(() => {
      stopped = `pg_dump took longer than ${Math.round(timeoutMs / 1000)} s`;
      child.kill('SIGKILL');
    }, timeoutMs);

    child.stdout?.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) {
        if (!stopped) stopped = `the schema is larger than ${Math.round(maxBytes / 1024 / 1024)} MB`;
        child.kill('SIGKILL');
        return;
      }
      out.push(chunk);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      err = (err + chunk.toString('utf8')).slice(-4000);
    });
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ sql: null, reason: `pg_dump could not start: ${scrub(e.message)}` });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (stopped) return resolve({ sql: null, reason: stopped });
      if (code !== 0) {
        const tail = scrub(err.replace(/[^\x20-\x7e\n]/g, '')).slice(-300);
        return resolve({ sql: null, reason: `pg_dump exited ${code}${tail ? `: ${tail}` : ''}` });
      }
      resolve({ sql: Buffer.concat(out).toString('utf8') });
    });
  });
}
