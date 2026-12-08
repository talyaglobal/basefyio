import { BadRequestException } from '@nestjs/common';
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
});
