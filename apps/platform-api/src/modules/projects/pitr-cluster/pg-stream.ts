import { spawn } from 'child_process';
import { Readable } from 'stream';
import { Client } from 'pg';
import { platformPgChildEnv, platformPgSsl } from '../../../common/pg/pg-ssl';

/**
 * pg_dump / pg_restore streamed through object storage, never through the
 * pod's disk: the api pod's writable paths are small emptyDirs (going over
 * one evicts the pod), and a project dump can be gigabytes.
 */

export interface PgLogin {
  host: string;
  port: number;
  user: string;
  password: string;
  sslmode?: 'disable' | 'prefer' | 'require';
}

export interface ObjectSink {
  putPlatformObjectStream(bucket: string, key: string, stream: Readable): Promise<void>;
  getPlatformObject(bucket: string, key: string): Promise<{ stream: Readable }>;
}

export interface RunOptions {
  env: NodeJS.ProcessEnv;
  input?: Readable;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Consume stdout as a stream (e.g. upload it); otherwise it is collected as text. */
  sink?: (stdout: Readable) => Promise<void>;
  maxStdout?: number;
}

export class PgToolError extends Error {
  constructor(
    readonly tool: string,
    readonly code: number | null,
    readonly stderr: string,
  ) {
    super(`${tool} exited with ${code}: ${stderr.slice(-2000)}`);
    this.name = 'PgToolError';
  }
}

/** Run a PostgreSQL client tool; exported for the final dump of a purge (compute-lifecycle.ts). */
export function runPgTool(cmd: string, args: string[], o: RunOptions): Promise<{ stdout: string; stderr: string }> {
  return run(cmd, args, o);
}

function run(cmd: string, args: string[], o: RunOptions): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      env: o.env,
      stdio: [o.input ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      ...(o.signal ? { signal: o.signal } : {}),
      ...(o.timeoutMs ? { timeout: o.timeoutMs } : {}),
    });
    let stdout = '';
    let stderr = '';
    let failed: unknown = null;
    let sinkDone: Promise<void> = Promise.resolve();
    const max = o.maxStdout ?? 64 * 1024 * 1024;
    if (o.sink) {
      sinkDone = o.sink(child.stdout!).catch((err) => {
        child.kill('SIGKILL');
        throw err;
      });
    } else {
      child.stdout!.on('data', (c: Buffer) => {
        if (stdout.length < max) stdout += c.toString();
      });
    }
    child.stderr!.on('data', (c: Buffer) => {
      if (stderr.length < 64 * 1024) stderr += c.toString();
    });
    if (o.input && child.stdin) {
      // pg_restore may stop reading early on an error; that is not ours to report.
      child.stdin.on('error', () => undefined);
      o.input.on('error', (err) => {
        failed = err;
        child.kill('SIGKILL');
      });
      o.input.pipe(child.stdin);
    }
    child.on('error', (err) => {
      failed = err;
    });
    child.on('close', (code) => {
      sinkDone
        .then(() => {
          if (failed) return reject(failed);
          if (code !== 0) return reject(new PgToolError(cmd, code, stderr));
          resolve({ stdout, stderr });
        })
        .catch(reject);
    });
  });
}

const pgEnv = (l: PgLogin): NodeJS.ProcessEnv => ({
  ...process.env,
  PGPASSWORD: l.password,
  PGCONNECT_TIMEOUT: '10',
  ...(l.sslmode ? { PGSSLMODE: l.sslmode } : {}),
  // A platform-owned host gets TLS from POSTGRES_TLS_MODE, whatever the login asked for.
  ...platformPgChildEnv(l.host),
});

export class PitrPgTools {
  /** pg_dump of one database, custom format, straight into object storage. */
  async dumpToStorage(
    login: PgLogin,
    dbName: string,
    storage: ObjectSink,
    bucket: string,
    key: string,
    signal: AbortSignal,
  ): Promise<void> {
    await run(
      'pg_dump',
      [
        '--host', login.host,
        '--port', String(login.port),
        '--username', login.user,
        '--dbname', dbName,
        '--format=custom',
        '--no-owner',
        '--no-acl',
        '--no-subscriptions',
        '--no-publications',
        '--no-password',
      ],
      {
        env: pgEnv(login),
        signal,
        sink: (stdout) => storage.putPlatformObjectStream(bucket, key, stdout),
      },
    );
  }

  /** TOC entries of a stored custom-format dump, or null when it cannot be listed. */
  async countObjects(storage: ObjectSink, bucket: string, key: string, signal: AbortSignal): Promise<number | null> {
    try {
      const { stream } = await storage.getPlatformObject(bucket, key);
      const { stdout } = await run('pg_restore', ['--list'], { env: process.env, input: stream, signal });
      return stdout.split('\n').filter((l) => l.trim() && !l.startsWith(';')).length;
    } catch {
      if (signal.aborted) throw signal.reason ?? new Error('restore aborted');
      return null;
    }
  }

  /**
   * Load a stored dump into a database. `--clean` makes the result exactly the
   * recovered state; `atomic` runs it as one transaction (all or nothing).
   */
  async restoreFromStorage(
    login: PgLogin,
    dbName: string,
    storage: ObjectSink,
    bucket: string,
    key: string,
    opts: { atomic: boolean; signal: AbortSignal; timeoutMs: number },
  ): Promise<void> {
    const { stream } = await storage.getPlatformObject(bucket, key);
    await run(
      'pg_restore',
      [
        '--host', login.host,
        '--port', String(login.port),
        '--username', login.user,
        '--dbname', dbName,
        '--clean',
        '--if-exists',
        '--no-owner',
        '--no-acl',
        '--no-password',
        ...(opts.atomic ? ['--single-transaction', '--exit-on-error'] : []),
      ],
      {
        env: pgEnv(login),
        input: stream,
        // Killing an all-or-nothing load rolls it back, so the job deadline may
        // stop it. An object-by-object one is allowed to finish instead.
        ...(opts.atomic ? { signal: opts.signal } : { timeoutMs: opts.timeoutMs }),
      },
    );
  }

  /** One short query against a server (connection check, catalog reads). */
  async query<T = any>(login: PgLogin, dbName: string, sql: string, params: unknown[] = []): Promise<T[]> {
    const client = new Client({
      host: login.host,
      port: login.port,
      user: login.user,
      password: login.password,
      database: dbName,
      connectionTimeoutMillis: 5_000,
      statement_timeout: 30_000,
      ssl: platformPgSsl(login.host) ?? (login.sslmode === 'require' ? { rejectUnauthorized: false } : undefined),
    });
    await client.connect();
    try {
      const res = await client.query(sql, params);
      return res.rows as T[];
    } finally {
      await client.end().catch(() => undefined);
    }
  }
}
