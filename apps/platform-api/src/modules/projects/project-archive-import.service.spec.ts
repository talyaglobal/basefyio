import { BadRequestException, ForbiddenException, HttpException, PayloadTooLargeException } from '@nestjs/common';
import { BucketNameInUseException } from '../storage/storage.service';
import { QuotaExceededException } from '../billing/quota.service';
import AdmZip = require('adm-zip');
import { ProjectArchiveImportService } from './project-archive-import.service';

describe('ProjectArchiveImportService guards', () => {
  const projects = {
    create: jest.fn(),
    getProjectForSupabaseImport: jest.fn(async () => ({ id: 'p1', name: 'Live App' })),
  };
  const svc = new ProjectArchiveImportService(projects as any, {} as any, {} as any, { append: jest.fn() } as any);
  const emptyZip = new AdmZip().toBuffer();
  const file = (buffer: Buffer) => ({ buffer }) as Express.Multer.File;

  beforeEach(() => jest.clearAllMocks());

  it('rejects a ZIP with no export files before creating a project', async () => {
    await expect(
      svc.importArchive(file(emptyZip), 'u1', { teamId: 't1', nameMode: 'new', newProjectName: 'x' }),
    ).rejects.toThrow(/not a basefyio project export/);
    expect(projects.create).not.toHaveBeenCalled();
  });

  it('rejects a non-ZIP upload with 400', async () => {
    await expect(
      svc.importArchive(file(Buffer.from('nope')), 'u1', { teamId: 't1', nameMode: 'new', newProjectName: 'x' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it.each([undefined, '', 'live app', 'Other'])(
    'refuses to override without the exact project name (%p)',
    async (confirmProjectName) => {
      await expect(
        svc.importArchive(file(emptyZip), 'u1', { existingProjectId: 'p1', confirmProjectName }),
      ).rejects.toThrow(/exact project name/);
    },
  );

  it('passes the confirmation, then still validates the archive', async () => {
    await expect(
      svc.importArchive(file(emptyZip), 'u1', { existingProjectId: 'p1', confirmProjectName: ' Live App ' }),
    ).rejects.toThrow(/not a basefyio project export/);
  });
});

jest.mock('child_process', () => ({
  ...jest.requireActual('child_process'),
  execFile: jest.fn((_cmd: string, _args: string[], _opts: any, cb: any) => cb(null, { stdout: '', stderr: '' })),
}));

// The restore talks to the project database over the driver, never through psql.
jest.mock('pg', () => {
  const instances: any[] = [];
  class Client {
    sent: string[] = [];
    copied: string[] = [];
    constructor(public cfg: any) {
      instances.push(this);
    }
    on() {
      return this;
    }
    async connect() {}
    async end() {}
    query(q: any) {
      if (typeof q === 'string') {
        this.sent.push(q);
        const failing = (global as any).__failStatement as RegExp | undefined;
        if (failing && failing.test(q)) {
          return Promise.reject(Object.assign(new Error('type "public.vector" does not exist'), { code: '42704' }));
        }
        return Promise.resolve({ rows: [] });
      }
      const conn = {
        query: (t: string) => this.sent.push(t),
        sendCopyFromChunk: (b: Buffer) => this.copied.push(b.toString('utf8')),
        endCopyFrom: () => {
          q.handleCommandComplete();
          q.handleReadyForQuery();
        },
        stream: { writable: true },
      };
      q.submit(conn);
      q.handleCopyInResponse(conn);
      return q;
    }
  }
  return { Client, __instances: instances };
});

describe('ProjectArchiveImportService restore (#318, #299)', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { execFile } = require('child_process');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const pgInstances: any[] = require('pg').__instances;
  const lastClient = () => pgInstances[pgInstances.length - 1];
  const { writeFileSync, existsSync } = require('fs');
  const dump = [
    'CREATE TABLE public.orders (id int);',
    '--',
    '-- Name: TABLE orders; Type: ACL; Schema: public; Owner: -',
    '--',
    'GRANT SELECT ON TABLE public.orders TO anon;',
    'GRANT ALL ON TABLE public.orders TO kb_src;',
    '',
  ].join('\n');
  const archive = (manifest: object, project: object) => {
    const zip = new AdmZip();
    zip.addFile('database/dump.sql', Buffer.from(dump));
    zip.addFile('manifest.json', Buffer.from(JSON.stringify(manifest)));
    zip.addFile('project.json', Buffer.from(JSON.stringify(project)));
    return zip.toBuffer();
  };
  const target = {
    id: 'p1', name: 'Live App', slug: 'live-app', teamId: 't1', dbHost: 'pg', dbPort: 5432,
    dbUser: 'kb_tgt', dbPassword: 'pw', dbName: 'db_t', keycloakRealm: 'r1',
    dataApiEnabled: true, autoGrantNewTables: false, rlsOnNewTables: true,
  };
  const script = () => (lastClient()?.sent ?? []).join('\n');
  const storage = { uploadPlatformFileFromPath: jest.fn(async () => ({ size: 1 })) };
  const prisma = { realtimeBinding: { createMany: jest.fn(async () => ({ count: 1 })) } };
  const projects = {
    create: jest.fn(async () => ({ ...target, id: 'p2', name: 'Copy', dbUser: 'kb_new' })),
    getProjectForSupabaseImport: jest.fn(async () => target),
  };
  const svc = new ProjectArchiveImportService(
    projects as any, {} as any, storage as any, { append: jest.fn() } as any, prisma as any,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    pgInstances.length = 0;
    (execFile as jest.Mock).mockImplementation((cmd: string, args: string[], _o: any, cb: any) => {
      if (cmd === 'pg_dump') writeFileSync(args[args.indexOf('-f') + 1], '-- current db\n');
      cb(null, { stdout: '', stderr: '' });
    });
  });

  it('overwrite saves a rollback copy first, drops what the backup lacks, keeps the dump grants', async () => {
    const res = await svc.importArchiveBuffer(
      archive({ databaseAcl: true }, { name: 'Live App', dbUser: 'kb_src' }), 'u1', { existingProjectId: 'p1' },
    );
    const order = (execFile as jest.Mock).mock.calls.map((c) => c[0]);
    expect(order).toEqual(['pg_dump']);
    expect(lastClient().cfg).toEqual(expect.objectContaining({ host: 'pg', user: 'kb_tgt', password: 'pw', database: 'db_t' }));
    expect((execFile as jest.Mock).mock.calls[0][1]).not.toContain('--no-acl');
    expect(storage.uploadPlatformFileFromPath).toHaveBeenCalledWith(
      'bf-platform-exports', expect.stringMatching(/^p1\/pre-restore-live-app-.*\.zip$/), expect.any(String), 'application/zip',
    );
    expect(res.rollbackCopy).toMatch(/^p1\/pre-restore-/);
    const sql = script();
    expect(sql.indexOf('DO $bf_overwrite$')).toBeLessThan(sql.indexOf('CREATE TABLE public.orders'));
    expect(sql).toContain("ARRAY['public.orders']::text[]");
    expect(sql).toContain('GRANT ALL ON TABLE public.orders TO "kb_tgt";');
    // Target keeps "Grant API access to new tables" off: re-applied as a REVOKE at the end.
    expect(sql.lastIndexOf('REVOKE SELECT, INSERT')).toBeGreaterThan(sql.indexOf('CREATE TABLE public.orders'));
  });

  it('overwrite stops before writing anything when the rollback copy fails', async () => {
    (execFile as jest.Mock).mockImplementation((cmd: string, _a: string[], _o: any, cb: any) =>
      cmd === 'pg_dump' ? cb(Object.assign(new Error('boom'), { stderr: 'connection refused' })) : cb(null, {}),
    );
    await expect(
      svc.importArchiveBuffer(archive({ databaseAcl: true }, { dbUser: 'kb_src' }), 'u1', { existingProjectId: 'p1' }),
    ).rejects.toThrow(/nothing was changed/);
    expect((execFile as jest.Mock).mock.calls.map((c) => c[0])).toEqual(['pg_dump']);
  });

  it('restore as new carries the Data access settings and realtime switches, no drop step', async () => {
    const res = await svc.importArchiveBuffer(
      archive(
        { databaseAcl: true },
        {
          name: 'qa', dbUser: 'kb_src', dataApiEnabled: true, autoGrantNewTables: false, rlsOnNewTables: true,
          realtimeBindings: [{ kind: 'table', entity: 'pub' }, { kind: 'bogus', entity: 'x' }],
        },
      ),
      'u1', { teamId: 't1', nameMode: 'new', newProjectName: 'Copy' },
    );
    expect(projects.create).toHaveBeenCalledWith(
      expect.objectContaining({ dataAccess: { dataApi: true, autoGrantNewTables: false, rlsOnNewTables: true } }), 'u1', 'ZIP',
    );
    expect(script()).not.toContain('$bf_overwrite$');
    expect(script()).toContain('TO "kb_new";');
    expect(prisma.realtimeBinding.createMany).toHaveBeenCalledWith({
      data: [{ projectId: 'p2', kind: 'table', entity: 'pub' }], skipDuplicates: true,
    });
    expect(res.warnings.join(' ')).toMatch(/Flows/);
    expect(existsSync).toBeDefined();
  });

  it('restore as new into a team at its project limit answers 402 with the plan message, not 500 (#9)', async () => {
    const message = 'You have reached the maximum of 2 projects on the Free plan. Please upgrade to create more projects.';
    projects.create.mockRejectedValueOnce(new QuotaExceededException(message, 'projects') as never);
    const err = await svc
      .importArchiveBuffer(archive({ databaseAcl: true }, { name: 'qa', dbUser: 'kb_src' }), 'u1', {
        teamId: 'full-team', nameMode: 'new', newProjectName: 'Copy',
      })
      .catch((e) => e);
    expect(err).toBeInstanceOf(QuotaExceededException);
    expect(err.getStatus()).toBe(402);
    expect(err.getResponse()).toMatchObject({ message, resource: 'projects' });
  });

  it('keeps the status of any deliberate HTTP error and only turns unexpected ones into 500', async () => {
    projects.create.mockRejectedValueOnce(new ForbiddenException('You are not a member of this team') as never);
    const forbidden = await svc
      .importArchiveBuffer(archive({}, { name: 'qa' }), 'u1', { teamId: 't9', nameMode: 'new', newProjectName: 'Copy' })
      .catch((e) => e);
    expect(forbidden).toBeInstanceOf(HttpException);
    expect(forbidden.getStatus()).toBe(403);

    projects.create.mockRejectedValueOnce(new Error('connection reset') as never);
    const broken = await svc
      .importArchiveBuffer(archive({}, { name: 'qa' }), 'u1', { teamId: 't1', nameMode: 'new', newProjectName: 'Copy' })
      .catch((e) => e);
    expect(broken.getStatus()).toBe(500);
  });

  it('an archive without privileges keeps the old behaviour and says so', async () => {
    const zip = new AdmZip();
    zip.addFile('database/dump.sql', Buffer.from('CREATE TABLE public.a (x int);\n'));
    zip.addFile('project.json', Buffer.from(JSON.stringify({ name: 'old' })));
    const res = await svc.importArchiveBuffer(zip.toBuffer(), 'u1', { teamId: 't1', nameMode: 'new', newProjectName: 'Copy' });
    expect(script()).not.toContain('REVOKE SELECT, INSERT');
    expect(res.warnings.join(' ')).toMatch(/before table privileges were included/);
  });
  it('an uploaded dump never reaches psql: meta-commands are not run, COPY data is streamed, the user is told', async () => {
    const zip = new AdmZip();
    zip.addFile(
      'database/dump.sql',
      Buffer.from(
        [
          'CREATE TABLE public.a (x text);',
          '\\! id > /tmp/pwned',
          '\\set leak `env`',
          '\\i /etc/hosts',
          'COPY public.a (x) FROM stdin;',
          '\\N',
          '\\.',
          '',
        ].join('\n'),
      ),
    );
    zip.addFile('project.json', Buffer.from(JSON.stringify({ name: 'evil' })));
    const res = await svc.importArchiveBuffer(zip.toBuffer(), 'u1', { teamId: 't1', nameMode: 'new', newProjectName: 'Copy' });
    expect((execFile as jest.Mock).mock.calls.map((c) => c[0])).not.toContain('psql');
    expect(lastClient().sent).toEqual(['CREATE TABLE public.a (x text);', 'COPY public.a (x) FROM stdin;']);
    expect(lastClient().copied.join('')).toBe('\\N\n');
    expect(res.warnings.join(' ')).toMatch(/3 psql command line\(s\) in database\/dump.sql were not run/);
  });

  describe('files of a restored project', () => {
    const files: any[] = [];
    const store = {
      ...storage,
      createBucket: jest.fn(async () => undefined),
      setBucketLimits: jest.fn(async () => undefined),
      uploadObjectStream: jest.fn(async (...a: any[]) => {
        const chunks: Buffer[] = [];
        for await (const c of a[4]) chunks.push(c);
        if (a[3] === 'big.bin') throw new PayloadTooLargeException('larger than the limit');
        if (a[3] === 'odd.bin') throw new Error('connect 10.0.0.1');
        files.push({ bucket: a[2], name: a[3], body: Buffer.concat(chunks).toString(), size: a[5], type: a[6], headers: a[7], meta: a[9] });
      }),
    };
    const restore = (entries: Record<string, unknown>) => {
      files.length = 0;
      const zip = new AdmZip();
      zip.addFile('project.json', Buffer.from('{"name":"x"}'));
      for (const [name, v] of Object.entries(entries)) zip.addFile(name, Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)));
      const importer = new ProjectArchiveImportService(projects as any, {} as any, store as any, { append: jest.fn() } as any, prisma as any);
      return importer.importArchiveBuffer(zip.toBuffer(), 'u1', { teamId: 't1', nameMode: 'new', newProjectName: 'Copy' });
    };

    it('come back with their type, cache time and metadata, and the bucket with its limits', async () => {
      await restore({
        'storage/buckets.json': [{ name: 'pics', public: true, fileSizeLimit: 1000, allowedMimeTypes: ['image/*'] }, { name: 'empty' }],
        'storage/files.json': [{ bucket: 'pics', name: 'a/b', contentType: 'image/png', cacheControl: 'max-age=60', metadata: '{"alt":"x"}' }],
        'storage/pics/a/b': 'png',
        'storage/pics/zero.txt': '',
      });
      expect(files).toEqual([
        { bucket: 'pics', name: 'a/b', body: 'png', size: 3, type: 'image/png', headers: { 'Cache-Control': 'max-age=60' }, meta: { alt: 'x' } },
        { bucket: 'pics', name: 'zero.txt', body: '', size: 0, type: 'text/plain', headers: {}, meta: undefined },
      ]);
      expect(store.setBucketLimits.mock.calls).toEqual([
        ['p2', 'pics', { fileSizeLimit: 1000, allowedMimeTypes: ['image/*'] }],
        ['p2', 'empty', { fileSizeLimit: null, allowedMimeTypes: null }],
      ]);
    });

    it('an older archive takes the type from the name; nonsense in the list is ignored', async () => {
      await restore({
        'storage/buckets.json': [{ name: 'pics' }],
        'storage/files.json': [null, 5, { bucket: 'pics', name: 'b.PNG', contentType: 'a\r\nX: y', metadata: '{broken' }],
        'storage/pics/b.PNG': 'x',
        'storage/pics/c.unknown': 'x',
      });
      expect(files.map((f) => [f.name, f.type, f.meta])).toEqual([
        ['b.PNG', 'image/png', undefined],
        ['c.unknown', 'application/octet-stream', undefined],
      ]);
    });

    it('never restores files into a bucket of another name that shares the storage name', async () => {
      store.createBucket.mockRejectedValueOnce(new BucketNameInUseException('user_files', 'user-files'));
      const res = await restore({ 'storage/buckets.json': [{ name: 'user_files' }], 'storage/user_files/a.txt': 'x' });
      expect(files).toEqual([]);
      expect(res.warnings).toContainEqual(expect.stringContaining('already used by the bucket "user-files"'));
    });

    it('a bucket that was already there keeps its limits, and a refused file says why', async () => {
      store.createBucket.mockRejectedValueOnce(new Error('exists'));
      const res = await restore({
        'storage/buckets.json': [{ name: 'pics', fileSizeLimit: 5 }],
        'storage/pics/big.bin': 'x',
        'storage/pics/odd.bin': 'x',
      });
      expect(store.setBucketLimits).not.toHaveBeenCalled();
      expect(res.warnings).toContain('Storage object skipped: pics/big.bin: larger than the limit');
      expect(res.warnings).toContain('Storage object skipped: pics/odd.bin');
    });
  });

  describe('extensions and skipped tables (#467)', () => {
    const importDump = (sql: string) => {
      const zip = new AdmZip();
      zip.addFile('database/dump.sql', Buffer.from(sql));
      zip.addFile('project.json', Buffer.from(JSON.stringify({ name: 'kb' })));
      return svc.importArchiveBuffer(zip.toBuffer(), 'u1', { teamId: 't1', nameMode: 'new', newProjectName: 'Copy' });
    };
    const adminSql = () =>
      pgInstances.filter((c) => c.cfg.user === 'kolaybase').flatMap((c) => c.sent as string[]);
    const saved = { host: process.env.POSTGRES_HOST, port: process.env.POSTGRES_PORT, user: process.env.POSTGRES_USER };
    beforeEach(() => {
      process.env.POSTGRES_HOST = 'pg';
      process.env.POSTGRES_PORT = '5432';
      process.env.POSTGRES_USER = 'kolaybase';
    });
    afterEach(() => {
      (global as any).__failStatement = undefined;
      for (const [k, v] of Object.entries({ POSTGRES_HOST: saved.host, POSTGRES_PORT: saved.port, POSTGRES_USER: saved.user })) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    });

    it('creates the allowlisted extensions of the dump as the admin login, never an unlisted one', async () => {
      const res = await importDump(
        [
          'CREATE EXTENSION IF NOT EXISTS plpgsql WITH SCHEMA pg_catalog;',
          'CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public;',
          'CREATE EXTENSION IF NOT EXISTS "pg_trgm";',
          'CREATE EXTENSION IF NOT EXISTS plpython3u;',
          'CREATE TABLE public.docs (id int, e public.vector(3));',
          '',
        ].join('\n'),
      );
      const sql = adminSql();
      expect(sql).toEqual(['CREATE EXTENSION IF NOT EXISTS "vector"', 'CREATE EXTENSION IF NOT EXISTS "pg_trgm"']);
      expect(sql.join('\n')).not.toMatch(/plpython3u|plpgsql/);
      expect(res.warnings.join(' ')).toMatch(/Extension "plpython3u" is not available on this platform/);
    });

    it('reports an extension the admin login could not create', async () => {
      (global as any).__failStatement = /^CREATE EXTENSION IF NOT EXISTS "vector"/;
      const res = await importDump('CREATE EXTENSION IF NOT EXISTS vector;\nCREATE TABLE public.a (x int);\n');
      expect(res.warnings.join(' ')).toMatch(/Extension problem: extension "vector" could not be created/);
    });

    it('says when the platform admin login does not reach the project database', async () => {
      process.env.POSTGRES_HOST = 'elsewhere';
      const res = await importDump('CREATE EXTENSION IF NOT EXISTS vector;\n');
      expect(adminSql()).toEqual([]);
      expect(res.warnings.join(' ')).toMatch(/need the platform admin login/);
    });

    it('names the tables the restore skipped', async () => {
      (global as any).__failStatement = /^CREATE TABLE public\.docs/;
      const res = await importDump(
        'CREATE TABLE public.docs (id int, e public.vector(3));\nCREATE TABLE public.ok (x int);\n',
      );
      const w = res.warnings.join(' ');
      expect(w).toMatch(/1 table\(s\) were not restored: public\.docs/);
      expect(w).toMatch(/type "public.vector" does not exist/);
      expect(w).not.toMatch(/public\.ok/);
    });

    it('stays quiet when every table is restored', async () => {
      const res = await importDump('CREATE TABLE public.ok (x int);\n');
      expect(res.warnings.join(' ')).not.toMatch(/not restored/);
    });
  });
});

describe('auth users on restore (#617)', () => {
  const run = async (authUsers?: any) => {
    const { mkdtempSync, writeFileSync } = require('node:fs');
    const { tmpdir } = require('node:os');
    const { join } = require('node:path');
    const file = join(mkdtempSync(join(tmpdir(), 'au-')), 'users.json');
    writeFileSync(file, JSON.stringify(Array.from({ length: 5 }, (_, i) => ({ email: `u${i}@x.io` }))));
    const keycloak = {
      importRealmUsers: jest.fn(async (_r: string, users: any[]) => {
        if (users.some((u) => u.email === 'u4@x.io')) throw new Error('boom');
        return users.map((u) => ({ action: u.email === 'u0@x.io' ? 'ADDED' : 'SKIPPED', username: u.username, id: u.id }));
      }),
    };
    const svc = new ProjectArchiveImportService(
      {} as any, keycloak as any, {} as any, { append: jest.fn() } as any, undefined, undefined, authUsers,
    );
    const warnings: string[] = [];
    return { restored: await (svc as any).restoreAuthUsers('r1', file, warnings), warnings };
  };

  it('collapses every skipped user into one line per cause, without addresses', async () => {
    const { restored, warnings } = await run();
    expect(restored).toBe(1);
    expect(warnings).toContain('3 auth user(s) skipped because they already exist in the project.');
    expect(warnings).toContain('1 auth user(s) could not be restored; see the project activity log or create them again.');
    expect(warnings.join(' ')).not.toContain('@x.io');
  });

  it('refreshes auth.users of a project that keeps it, and a failure there does not fail the restore', async () => {
    const on = { projectForRealm: jest.fn(async () => 'p1'), backfill: jest.fn(async () => { throw new Error('refused'); }) };
    expect((await run(on)).restored).toBe(1);
    expect(on.backfill).toHaveBeenCalledWith('p1');
    const off = { projectForRealm: jest.fn(async () => null), backfill: jest.fn() };
    await run(off);
    expect(off.backfill).not.toHaveBeenCalled();
  });
});
