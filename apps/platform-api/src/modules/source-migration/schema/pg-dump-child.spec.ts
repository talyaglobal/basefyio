import { EventEmitter } from 'events';
import { PassThrough } from 'stream';
import { existsSync, mkdtempSync, readdirSync, rmdirSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  dumpSchemaWithChild,
  excludeTableArgs,
  migrationTmpDir,
  snapshotArgs,
  pgDumpChildEnabled,
  pgDumpConnInfo,
  type PgDumpTarget,
} from './pg-dump-child';

const PASSWORD = 'canary-Pa55word-7f3c';
const target: PgDumpTarget = {
  host: 'db.example.com',
  address: '93.184.215.14',
  family: 4,
  port: 5432,
  user: 'reader',
  database: 'app',
};

/** A fake child: writes `stdout`/`stderr`, then exits with `code` (or never, when `hang`). */
function fakeSpawn(o: { stdout?: string | Buffer; stderr?: string; code?: number; hang?: boolean; error?: Error }) {
  const calls: Array<{ cmd: string; args: string[]; opts: any }> = [];
  const fn = jest.fn((cmd: string, args: string[], opts: any) => {
    calls.push({ cmd, args, opts });
    const child: any = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = jest.fn(() => setImmediate(() => child.emit('close', null)));
    setImmediate(() => {
      if (o.error) return child.emit('error', o.error);
      if (o.stdout) child.stdout.write(o.stdout);
      if (o.stderr) child.stderr.write(o.stderr);
      if (!o.hang) setImmediate(() => child.emit('close', o.code ?? 0));
    });
    return child;
  });
  return { fn, calls };
}

const run = (spawn: ReturnType<typeof fakeSpawn>, extra: Record<string, unknown> = {}) =>
  dumpSchemaWithChild(target, {
    password: PASSWORD,
    sourceMajor: 15,
    clientMajor: async () => 16,
    spawnFn: spawn.fn as any,
    tls: { ca: ['-----BEGIN CERTIFICATE-----\nPINNED\n-----END CERTIFICATE-----'] },
    ...extra,
  });

describe('pgDumpConnInfo', () => {
  it('pins the address, keeps the name for the certificate, and quotes every value', () => {
    const info = pgDumpConnInfo({ ...target, user: "o'brien\\x" }, { sslmode: 'verify-full', sslrootcert: '/tmp/r.pem' });
    expect(info).toBe(
      "host='db.example.com' hostaddr='93.184.215.14' port='5432' user='o\\'brien\\\\x' dbname='app' " +
        "sslmode='verify-full' connect_timeout='10' application_name='basefyio-migration' sslrootcert='/tmp/r.pem'",
    );
  });
});

describe('dumpSchemaWithChild', () => {
  it('returns the dump, run with verified TLS against the checked address', async () => {
    const spawn = fakeSpawn({ stdout: 'CREATE TABLE public.items ();' });
    await expect(run(spawn)).resolves.toEqual({ sql: 'CREATE TABLE public.items ();' });
    const { cmd, args, opts } = spawn.calls[0];
    expect(cmd).toBe('pg_dump');
    expect(args).toEqual(
      expect.arrayContaining(['--schema-only', '--schema=public', '--no-owner', '--no-privileges', '--no-comments']),
    );
    const dbname = args.find((a) => a.startsWith('--dbname='))!;
    expect(dbname).toContain("hostaddr='93.184.215.14'");
    expect(dbname).toContain("sslmode='verify-full'");
    expect(dbname).toMatch(/sslrootcert='[^']+roots\.pem'/);
    // The password only in the child's environment; nothing else of this process's environment leaks in.
    expect(args.join(' ')).not.toContain(PASSWORD);
    expect(Object.keys(opts.env).sort()).toEqual(['LANG', 'PATH', 'PGCONNECT_TIMEOUT', 'PGPASSFILE', 'PGPASSWORD']);
    expect(opts.env.PGPASSWORD).toBe(PASSWORD);
    // No password file is read: without HOME libpq would fall back to the process owner's ~/.pgpass.
    expect(opts.env.PGPASSFILE).toBe('/dev/null');
  });

  it('leaves out the tables it is told to, each as one quoted --exclude-table argument', async () => {
    const spawn = fakeSpawn({ stdout: 'x' });
    await run(spawn, { excludeTables: ['public.logs', 'public.Audit-Log'] });
    const { args } = spawn.calls[0];
    expect(args).toEqual(expect.arrayContaining(['--exclude-table="public"."logs"', '--exclude-table="public"."Audit-Log"']));
    expect(args.indexOf('--exclude-table="public"."logs"')).toBeLessThan(args.findIndex((a) => a.startsWith('--dbname=')));
  });

  it('does not start pg_dump when a table to leave out is not a plain schema.table name', async () => {
    const spawn = fakeSpawn({ stdout: 'x' });
    const out = await run(spawn, { excludeTables: ['public.x" --file=/etc/passwd'] });
    expect(out.sql).toBeNull();
    expect(spawn.fn).not.toHaveBeenCalled();
  });

  it('uses require (encrypted, unverified) only for an explicit trustCertificate', async () => {
    const spawn = fakeSpawn({ stdout: 'x' });
    await run(spawn, { tls: { trustCertificate: true } });
    const dbname = spawn.calls[0].args.find((a) => a.startsWith('--dbname='))!;
    expect(dbname).toContain("sslmode='require'");
    expect(dbname).not.toContain('sslrootcert');
    expect(dbname).not.toMatch(/sslmode='(disable|allow|prefer)'/);
  });

  it('refuses a source newer than the local client without starting it', async () => {
    const spawn = fakeSpawn({ stdout: 'x' });
    await expect(run(spawn, { sourceMajor: 17 })).resolves.toEqual({
      sql: null,
      reason: 'the source runs PostgreSQL 17, newer than the pg_dump 16 available here',
    });
    expect(spawn.fn).not.toHaveBeenCalled();
  });

  it('says when there is no pg_dump at all', async () => {
    const spawn = fakeSpawn({ stdout: 'x' });
    await expect(run(spawn, { clientMajor: async () => null })).resolves.toEqual({
      sql: null,
      reason: 'pg_dump is not installed here',
    });
  });

  it('reports the exit code and the last error lines, never the password', async () => {
    const spawn = fakeSpawn({
      code: 1,
      stderr: `pg_dump: error: connection to server failed: FATAL: password "${PASSWORD}" authentication failed\n`,
    });
    const result = await run(spawn);
    expect(result.sql).toBeNull();
    expect(result.reason).toMatch(/^pg_dump exited 1: pg_dump: error: connection to server failed/);
    expect(result.reason).not.toContain(PASSWORD);
    expect(result.reason).toContain('***');
  });

  it('stops a dump that grows past the cap', async () => {
    const spawn = fakeSpawn({ stdout: Buffer.alloc(2048, 65), hang: true });
    await expect(run(spawn, { maxBytes: 1024 })).resolves.toEqual({
      sql: null,
      reason: 'the schema is larger than 0 MB',
    });
  });

  it('stops a dump that runs too long', async () => {
    const spawn = fakeSpawn({ hang: true });
    await expect(run(spawn, { timeoutMs: 20 })).resolves.toEqual({ sql: null, reason: 'pg_dump took longer than 0 s' });
  });

  it('says when the binary could not start', async () => {
    const spawn = fakeSpawn({ error: Object.assign(new Error('spawn pg_dump ENOENT'), { code: 'ENOENT' }) });
    await expect(run(spawn)).resolves.toEqual({ sql: null, reason: 'pg_dump could not start: spawn pg_dump ENOENT' });
  });
});

describe('MIGRATION_PGDUMP_CHILD', () => {
  it('is on unless set to off', () => {
    expect(pgDumpChildEnabled({})).toBe(true);
    expect(pgDumpChildEnabled({ MIGRATION_PGDUMP_CHILD: 'off' })).toBe(false);
  });
});

describe('MIGRATION_TMPDIR', () => {
  const ORIGINAL = process.env.MIGRATION_TMPDIR;
  afterEach(() => {
    if (ORIGINAL === undefined) delete process.env.MIGRATION_TMPDIR;
    else process.env.MIGRATION_TMPDIR = ORIGINAL;
  });

  it('defaults to the system temp directory, as before', () => {
    expect(migrationTmpDir({})).toBe(tmpdir());
    expect(migrationTmpDir({ MIGRATION_TMPDIR: '  ' })).toBe(tmpdir());
    expect(migrationTmpDir({ MIGRATION_TMPDIR: '/scratch' })).toBe('/scratch');
  });

  it('puts the CA bundle under MIGRATION_TMPDIR and removes it after the run', async () => {
    const scratch = mkdtempSync(join(tmpdir(), 'mig-tmp-spec-'));
    process.env.MIGRATION_TMPDIR = scratch;
    try {
      const spawn = fakeSpawn({ stdout: 'CREATE TABLE t ();' });
      const res = await run(spawn);
      expect(res.sql).toContain('CREATE TABLE');
      const dbname = spawn.calls[0].args.find((a) => a.startsWith('--dbname='))!;
      expect(dbname).toContain(`sslrootcert='${scratch}/pgdump-`);
      expect(readdirSync(scratch)).toEqual([]);
    } finally {
      if (existsSync(scratch)) rmdirSync(scratch);
    }
  });
});

describe('excludeTableArgs', () => {
  it('quotes both halves so pg_dump matches them literally', () => {
    expect(excludeTableArgs(['public.users'])).toEqual(['--exclude-table="public"."users"']);
    expect(excludeTableArgs()).toEqual([]);
  });

  it.each([['public.*'], ['public.a b'], ['users'], ['public.a;drop'], ['public."x"'], ['-public.x']])(
    'refuses %s',
    (name) => {
      expect(() => excludeTableArgs([name])).toThrow(/not a schema\.table name/);
    },
  );
});

describe('snapshotArgs', () => {
  it('passes an exported snapshot id as one argument', () => {
    expect(snapshotArgs('00000003-0000001B-1')).toEqual(['--snapshot=00000003-0000001B-1']);
    expect(snapshotArgs(undefined)).toEqual([]);
  });

  it.each([['x'], ['00000003-1; rm'], ["1-1' --"], ['-1-1'], ['']])('refuses %p', (id) => {
    expect(() => snapshotArgs(id)).toThrow(/not a snapshot id/);
  });
});
