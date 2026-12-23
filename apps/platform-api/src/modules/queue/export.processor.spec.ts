// The export processor's real dependencies reach Keycloak (ESM-only client),
// Postgres and MinIO; only their identities matter for constructing it here.
jest.mock('../auth/keycloak-admin.service', () => ({ KeycloakAdminService: class {} }));
jest.mock('../projects/projects.service', () => ({ ProjectsService: class {} }));
jest.mock('../../prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('../storage/storage.service', () => ({ StorageService: class {} }));

const execFileMock = jest.fn();
jest.mock('child_process', () => ({
  ...jest.requireActual('child_process'),
  execFile: (...args: any[]) => execFileMock(...args),
}));

const pgClients: any[] = [];
const pgClientFactory = jest.fn();
jest.mock('pg', () => ({
  ...jest.requireActual('pg'),
  Client: jest.fn().mockImplementation((opts: unknown) => {
    const c = pgClientFactory(opts);
    pgClients.push(c);
    return c;
  }),
}));

import { existsSync } from 'fs';
import { mkdtemp, readFile, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { Readable } from 'stream';
import { ExportProcessor } from './export.processor';
import { resetBackupKeyCache } from '../projects/backups/backup-crypto';

const project = {
  id: 'p1',
  slug: 'shop',
  name: 'Shop',
  dbHost: 'postgres',
  dbPort: 5432,
  dbUser: 'p_shop',
  dbPassword: 'secret',
  dbName: 'p_shop_db',
  keycloakRealm: 'shop',
};

/** The pg_dump argument list of a shared-cluster project: platform admin login, no counting. */
function baseDumpArgs(outputPath: string) {
  return [
    '--host', 'postgres',
    '--port', '5432',
    '--username', 'platform_admin',
    '--dbname', 'p_shop_db',
    '--format=plain',
    '--no-owner',
    '--no-subscriptions',
    '--no-publications',
    '--clean',
    '--if-exists',
    '-f', outputPath,
  ];
}

const ADMIN_CONFIG: Record<string, any> = {
  'database.host': 'postgres',
  'database.port': 5432,
  'database.user': 'platform_admin',
  'database.password': 'admin-pass-123',
};

function okExec() {
  execFileMock.mockImplementation((_cmd: string, _args: string[], _opts: unknown, cb: any) =>
    cb(null, { stdout: '', stderr: '' }),
  );
}

/** A pg client that exports a snapshot and reports one table with 5 rows. */
function countingClient(overrides: { connect?: () => Promise<void> } = {}) {
  return {
    connect: jest.fn(overrides.connect ?? (async () => undefined)),
    end: jest.fn(async () => undefined),
    query: jest.fn(async (sql: string) => {
      if (/pg_export_snapshot/.test(sql)) return { rows: [{ snap: '00000003-0000001B-1' }] };
      if (/from pg_class/.test(sql)) return { rows: [{ schema: 'public', table: 'items' }] };
      if (/count\(\*\)/.test(sql)) return { rows: [{ n: '5' }] };
      return { rows: [] };
    }),
  };
}

function makeProcessor(over: Partial<Record<string, any>> = {}) {
  const processor: any = Object.create(ExportProcessor.prototype);
  processor.logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
  processor.exportBucket = 'bf-platform-exports';
  processor.autoBackupBucket = 'bf-platform-auto-backups';
  processor.prisma = { project: { findFirst: jest.fn(async () => project) } };
  processor.storage = {
    ensurePlatformBucket: jest.fn(async () => undefined),
    uploadPlatformFileFromPath: jest.fn(async () => ({ size: 1234 })),
  };
  processor.activity = { append: jest.fn(async () => undefined) };
  processor.offsite = { copyFile: jest.fn(async () => 'uploaded') };
  processor.config = { get: (k: string) => ADMIN_CONFIG[k] };
  Object.assign(processor, over);
  return processor;
}

const ENV_KEYS = ['BACKUP_TABLE_COUNTS', 'BACKUP_ENCRYPT_LOCAL', 'BACKUP_ENC_KEY'];
const saved: Record<string, string | undefined> = {};
let dir: string;

beforeEach(async () => {
  for (const k of ENV_KEYS) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  resetBackupKeyCache();
  execFileMock.mockReset();
  pgClientFactory.mockReset();
  pgClients.length = 0;
  dir = await mkdtemp(join(tmpdir(), 'bf-export-spec-'));
});

afterEach(async () => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  resetBackupKeyCache();
  await rm(dir, { recursive: true, force: true });
});

describe('ExportProcessor.exportDatabase — dump-time table counts', () => {
  it('dumps under the exported snapshot and writes tables.json from the same snapshot', async () => {
    okExec();
    pgClientFactory.mockImplementation(() => countingClient());
    const processor = makeProcessor();
    const out = join(dir, 'dump.sql');
    const counts = join(dir, 'tables.json');

    await processor.exportDatabase(project, out, counts);

    expect(execFileMock).toHaveBeenCalledTimes(1);
    const [cmd, args] = execFileMock.mock.calls[0];
    expect(cmd).toBe('pg_dump');
    expect(args).toEqual([...baseDumpArgs(out), '--snapshot=00000003-0000001B-1']);

    const client = pgClients[0];
    expect(client.query).toHaveBeenCalledWith('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    expect(client.query).toHaveBeenCalledWith('COMMIT');
    expect(client.end).toHaveBeenCalled();

    const written = JSON.parse(await readFile(counts, 'utf8'));
    expect(written).toMatchObject({
      formatVersion: 1,
      snapshot: '00000003-0000001B-1',
      tables: [{ schema: 'public', table: 'items', rows: 5 }],
    });
  });

  it('falls back to the plain dump, unchanged, when the count session cannot connect', async () => {
    okExec();
    pgClientFactory.mockImplementation(() =>
      countingClient({ connect: async () => Promise.reject(new Error('too many connections')) }),
    );
    const processor = makeProcessor();
    const out = join(dir, 'dump.sql');
    const counts = join(dir, 'tables.json');

    await processor.exportDatabase(project, out, counts);

    expect(execFileMock).toHaveBeenCalledTimes(1);
    expect(execFileMock.mock.calls[0][1]).toEqual(baseDumpArgs(out));
    expect(existsSync(counts)).toBe(false);
    expect(processor.logger.warn).toHaveBeenCalled();
  });

  it('BACKUP_TABLE_COUNTS=false runs the plain dump and opens no count session', async () => {
    process.env.BACKUP_TABLE_COUNTS = 'false';
    okExec();
    const processor = makeProcessor();
    const out = join(dir, 'dump.sql');
    const counts = join(dir, 'tables.json');

    await processor.exportDatabase(project, out, counts);

    expect(pgClientFactory).not.toHaveBeenCalled();
    expect(execFileMock.mock.calls[0][1]).toEqual(baseDumpArgs(out));
    expect(existsSync(counts)).toBe(false);
  });

  it('retries without the snapshot when pg_dump rejects it, and writes no counts', async () => {
    let call = 0;
    execFileMock.mockImplementation((_cmd: string, _args: string[], _opts: unknown, cb: any) => {
      call++;
      if (call === 1) cb(Object.assign(new Error('invalid snapshot identifier'), { stderr: 'invalid snapshot' }));
      else cb(null, { stdout: '', stderr: '' });
    });
    pgClientFactory.mockImplementation(() => countingClient());
    const processor = makeProcessor();
    const out = join(dir, 'dump.sql');
    const counts = join(dir, 'tables.json');

    await processor.exportDatabase(project, out, counts);

    expect(execFileMock).toHaveBeenCalledTimes(2);
    expect(execFileMock.mock.calls[0][1]).toContain('--snapshot=00000003-0000001B-1');
    expect(execFileMock.mock.calls[1][1]).toEqual(baseDumpArgs(out));
    expect(existsSync(counts)).toBe(false);
    expect(pgClients[0].end).toHaveBeenCalled();
  });
});

describe('ExportProcessor.process — off-site copy of the nightly archive', () => {
  const job = (autoBackup: boolean) => ({
    id: 'job-1',
    data: {
      projectId: 'p1',
      userId: 'u1',
      includeDatabase: false,
      includeAuth: false,
      includeStorage: false,
      includeConfig: false,
      autoBackup,
    },
    updateProgress: jest.fn(async () => undefined),
  });

  it('copies an auto-backup off-site while the zip is still on disk', async () => {
    const processor = makeProcessor();
    let fileExistedAtCopy = false;
    processor.offsite.copyFile.mockImplementation(async (input: { localPath: string }) => {
      fileExistedAtCopy = existsSync(input.localPath);
      return 'uploaded';
    });

    const result = await processor.process(job(true));

    expect(processor.offsite.copyFile).toHaveBeenCalledTimes(1);
    const input = processor.offsite.copyFile.mock.calls[0][0];
    expect(input).toMatchObject({
      kind: 'AUTO_BACKUP',
      projectId: 'p1',
      localBucket: 'bf-platform-auto-backups',
      localKey: result.objectKey,
      size: 1234,
    });
    expect(result.objectKey).toMatch(/^p1\/job-1-auto-backup-shop-.*\.zip$/);
    expect(fileExistedAtCopy).toBe(true);
    // Temp directory is cleaned up afterwards, as before.
    expect(existsSync(input.localPath)).toBe(false);
  });

  it('never copies a manual export off-site', async () => {
    const processor = makeProcessor();
    const result = await processor.process(job(false));
    expect(processor.offsite.copyFile).not.toHaveBeenCalled();
    expect(result.bucket).toBe('bf-platform-exports');
  });

  it('stores the nightly archive encrypted when BACKUP_ENCRYPT_LOCAL is on and a key exists', async () => {
    process.env.BACKUP_ENCRYPT_LOCAL = 'true';
    process.env.BACKUP_ENC_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    resetBackupKeyCache();
    const processor = makeProcessor();

    const result = await processor.process(job(true));

    expect(result.objectKey).toMatch(/\.zip\.enc$/);
    const [bucket, key, path, contentType] = processor.storage.uploadPlatformFileFromPath.mock.calls[0];
    expect(bucket).toBe('bf-platform-auto-backups');
    expect(key).toBe(result.objectKey);
    expect(path).toMatch(/\.zip\.enc$/);
    expect(contentType).toBe('application/octet-stream');
    expect(processor.offsite.copyFile.mock.calls[0][0].localKey).toBe(result.objectKey);
  });

  it('a backup without its users or files says so in the project log', async () => {
    const processor = makeProcessor();
    processor.exportAuth = jest.fn().mockRejectedValue(new Error('sign-in server did not answer'));
    processor.exportStorage = jest.fn().mockResolvedValue({ buckets: 1, objects: 4, bytes: 9, missing: 2 });
    const j: any = job(true);
    j.data = { ...j.data, includeAuth: true, includeStorage: true };
    const result = await processor.process(j);
    expect(result.notIncluded).toEqual(['users and sign-in settings', '2 stored file(s)']);
    const done = processor.activity.append.mock.calls.map((c: any[]) => c[1]).find((e: any) => e.title === 'Daily auto-backup completed');
    expect(done.detail).toMatch(/\.zip \(not included: users and sign-in settings, 2 stored file\(s\)\)$/);
  });

  it('a failed off-site copy does not fail the backup', async () => {
    const processor = makeProcessor();
    processor.offsite.copyFile.mockResolvedValue('failed');
    await expect(processor.process(job(true))).resolves.toMatchObject({ bucket: 'bf-platform-auto-backups' });
  });
});

describe('ExportProcessor.exportDatabase — row security', () => {
  it('dumps with the platform admin login via PGPASSWORD, never the project role or its password', async () => {
    okExec();
    process.env.BACKUP_TABLE_COUNTS = 'false';
    const processor = makeProcessor();
    await processor.exportDatabase(project, join(dir, 'dump.sql'), join(dir, 'tables.json'));

    const [cmd, args, opts] = execFileMock.mock.calls[0];
    expect(cmd).toBe('pg_dump');
    expect(args[args.indexOf('--username') + 1]).toBe('platform_admin');
    expect(args).not.toContain('p_shop');
    expect(opts.env.PGPASSWORD).toBe('admin-pass-123');
    expect(args.join(' ')).not.toContain('admin-pass-123');
    expect(args.join(' ')).not.toContain('secret');
    expect(args).not.toContain('--enable-row-security');
    expect(args).toEqual(expect.arrayContaining(['--no-owner', '--clean', '--if-exists']));
    // Privileges are kept since #318; a restore maps them onto the target project's roles.
    expect(args).not.toContain('--no-acl');
  });

  it('opens the count session with the same admin login, so counts see every row', async () => {
    okExec();
    pgClientFactory.mockImplementation(() => countingClient());
    const processor = makeProcessor();
    await processor.exportDatabase(project, join(dir, 'dump.sql'), join(dir, 'tables.json'));

    const { Client } = jest.requireMock('pg');
    expect(Client).toHaveBeenLastCalledWith(
      expect.objectContaining({ user: 'platform_admin', password: 'admin-pass-123', database: 'p_shop_db' }),
    );
    for (const call of execFileMock.mock.calls) expect(call[1]).not.toContain('--enable-row-security');
  });

  it('keeps the project login for a project on a dedicated host', async () => {
    okExec();
    process.env.BACKUP_TABLE_COUNTS = 'false';
    const processor = makeProcessor();
    await processor.exportDatabase({ ...project, dbHost: 'dedicated-1' }, join(dir, 'dump.sql'));

    const [, args, opts] = execFileMock.mock.calls[0];
    expect(args[args.indexOf('--username') + 1]).toBe('p_shop');
    expect(opts.env.PGPASSWORD).toBe('secret');
    expect(args).not.toContain('--enable-row-security');
  });

  it('records the stderr tail, without secrets, in the "Daily auto-backup failed" detail', async () => {
    process.env.BACKUP_TABLE_COUNTS = 'false';
    const stderr =
      'pg_dump: error: query failed: ERROR:  query would be affected by row-level security policy for table "activity_timeline"\n' +
      'pg_dump: detail: Query was: COPY public.activity_timeline (id, at) TO stdout; password admin-pass-123';
    execFileMock.mockImplementation((_cmd: string, args: string[], _opts: unknown, cb: any) =>
      cb(Object.assign(new Error(`Command failed: pg_dump ${args.join(' ')}\n${stderr}`), { stderr })),
    );
    const processor = makeProcessor();
    const job = {
      id: 'j1',
      data: { projectId: 'p1', includeDatabase: true, includeAuth: false, includeStorage: false, includeConfig: false, autoBackup: true },
      updateProgress: jest.fn(async () => undefined),
    };

    await expect(processor.process(job)).rejects.toThrow(/row-level security/);

    const failed = processor.activity.append.mock.calls
      .map((c: any[]) => c[1])
      .find((e: any) => e.title === 'Daily auto-backup failed');
    expect(failed).toBeDefined();
    expect(failed.detail).toMatch(/^pg_dump failed: /);
    expect(failed.detail).toContain('row-level security policy for table "activity_timeline"');
    expect(failed.detail).toContain('COPY public.activity_timeline');
    expect(failed.detail).not.toContain('--host');
    expect(failed.detail).not.toContain('admin-pass-123');
    expect(failed.detail.length).toBeLessThanOrEqual('pg_dump failed: '.length + 301);
  });
});

describe('ExportProcessor.process — a nightly backup is tried again', () => {
  const job = (attemptsMade: number, attempts = 3) => ({
    id: 'j1',
    attemptsMade,
    opts: { attempts },
    data: { projectId: 'p1', includeDatabase: true, includeAuth: false, includeStorage: false, includeConfig: false, autoBackup: true },
    updateProgress: jest.fn(async () => undefined),
  });
  const titles = (p: any) => p.activity.append.mock.calls.map((c: any[]) => c[1].title);
  beforeEach(() => {
    process.env.BACKUP_TABLE_COUNTS = 'false';
    execFileMock.mockImplementation((_cmd: string, _args: string[], _opts: unknown, cb: any) =>
      cb(Object.assign(new Error('Command failed'), { stderr: 'pg_dump: error: connection refused' })),
    );
  });

  it('records one failed night after the last try, not one per try', async () => {
    const processor = makeProcessor();
    for (const made of [0, 1]) await expect(processor.process(job(made))).rejects.toThrow(/connection refused/);
    expect(titles(processor)).not.toContain('Daily auto-backup failed');
    await expect(processor.process(job(2))).rejects.toThrow(/connection refused/);
    expect(titles(processor).filter((t: string) => t === 'Daily auto-backup failed')).toHaveLength(1);
  });

  it('does not try again for a project that is gone', async () => {
    const processor = makeProcessor();
    processor.prisma.project.findFirst.mockResolvedValue(null);
    await expect(processor.process(job(0))).rejects.toMatchObject({ name: 'UnrecoverableError' });
  });
});

describe('ExportProcessor.createZipArchive — the database dump is never left out', () => {
  const storage = { ensurePlatformBucket: jest.fn(async () => undefined) };
  const make = () => {
    const p: any = makeProcessor();
    p.storage = storage;
    p.exportBucket = 'exports';
    return p;
  };

  it('puts database/dump.sql in the archive, streamed from disk', async () => {
    const { mkdir, writeFile, stat } = await import('fs/promises');
    await mkdir(join(dir, 'root', 'database'), { recursive: true });
    await writeFile(join(dir, 'root', 'database', 'dump.sql'), 'SELECT 1;\n'.repeat(1000));
    const out = join(dir, 'out.zip');
    await make().createZipArchive(join(dir, 'root'), out, true);
    expect((await stat(out)).size).toBeGreaterThan(0);
    // The zip's central directory lists entry names in plain text.
    expect((await readFile(out)).includes('database/dump.sql')).toBe(true);
  });

  it('refuses to write a backup when the database was requested but the dump is missing', async () => {
    const { mkdir } = await import('fs/promises');
    await mkdir(join(dir, 'root'), { recursive: true });
    await expect(make().createZipArchive(join(dir, 'root'), join(dir, 'out.zip'), true)).rejects.toThrow(/dump is missing/);
  });
});

describe('ExportProcessor.exportStorage: one unreadable file does not cost the others', () => {
  const objects = (names: string[]) => names.map((name) => ({ name, size: 3 }));
  const run = (names: string[], read: (name: string) => Readable = () => Readable.from(['abc'])) => {
    const processor = makeProcessor({
      storage: {
        listBuckets: async () => [{ name: 'docs' }],
        listObjects: async () => objects(names),
        getObject: async (_p: string, _u: undefined, _b: string, name: string) => ({ stream: read(name) }),
      },
    });
    return processor.exportStorage('p1', dir);
  };
  const listed = async () => JSON.parse(await readFile(join(dir, 'not-exported.json'), 'utf8')).map((m: any) => m.name);

  it('writes every file and no list when all are readable', async () => {
    expect(await run(['a.txt', 'deep/er/b.txt'])).toEqual({ buckets: 1, objects: 2, bytes: 6 });
    expect(await readFile(join(dir, 'docs', 'deep', 'er', 'b.txt'), 'utf8')).toBe('abc');
    expect(existsSync(join(dir, 'not-exported.json'))).toBe(false);
  });

  it('records the type, cache time and own metadata of each file', async () => {
    const metaData = { 'content-type': 'image/png', 'cache-control': 'max-age=60', 'user-metadata': '{"alt":"x"}', other: 'y' };
    const processor = makeProcessor({
      storage: {
        listBuckets: async () => [{ name: 'docs' }],
        listObjects: async () => objects(['a.bin']),
        getObject: async () => ({ stream: Readable.from(['abc']), stat: { metaData } }),
      },
    });
    await processor.exportStorage('p1', dir);
    expect(JSON.parse(await readFile(join(dir, 'files.json'), 'utf8'))).toEqual([
      { bucket: 'docs', name: 'a.bin', contentType: 'image/png', cacheControl: 'max-age=60', metadata: '{"alt":"x"}' },
    ]);
  });

  it('lists a file that is gone, cut short, or whose name is taken by another path, and keeps the rest', async () => {
    const result = await run(['a', 'gone', 'cut', 'a/b', 'x//y', 'x/y', 'z'], (name) => {
      if (name === 'gone') throw new Error('Object "gone" not found');
      if (name === 'cut') return Readable.from((async function* () { yield 'ab'; throw new Error('aborted'); })());
      return Readable.from([name === 'x/y' ? 'second' : 'abc']);
    });
    expect(result).toEqual({ buckets: 1, objects: 3, bytes: 9, missing: 4 });
    expect(await listed()).toEqual(['gone', 'cut', 'a/b', 'x/y']);
    expect(existsSync(join(dir, 'docs', 'cut'))).toBe(false);
    expect(await readFile(join(dir, 'docs', 'x', 'y'), 'utf8')).toBe('abc');
    expect(await readFile(join(dir, 'not-exported.json'), 'utf8')).not.toContain(dir);
  });

  it('never writes outside the bucket folder', async () => {
    expect(await run(['../../escape.txt'])).toMatchObject({ objects: 0, missing: 1 });
    expect(existsSync(join(dir, '..', 'escape.txt'))).toBe(false);
  });

  it('gives up when the store itself does not answer', async () => {
    const names = Array.from({ length: 50 }, (_, i) => `f${i}`);
    await expect(run(names, () => { throw new Error('connect ECONNREFUSED'); })).rejects.toThrow('ECONNREFUSED');
  });
});
