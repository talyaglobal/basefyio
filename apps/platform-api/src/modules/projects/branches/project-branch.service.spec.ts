const clientQuery = jest.fn();
const clientConnect = jest.fn().mockResolvedValue(undefined);
const clientEnd = jest.fn().mockResolvedValue(undefined);
const clientCtor = jest.fn();
jest.mock('pg', () => ({
  Client: jest.fn().mockImplementation((opts: unknown) => {
    clientCtor(opts);
    return { connect: clientConnect, query: clientQuery, end: clientEnd };
  }),
  Pool: jest.fn(),
}));

const execFileMock = jest.fn();
jest.mock('child_process', () => ({
  execFile: (...args: any[]) => execFileMock(...args),
}));

jest.mock('../../../prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('../projects.service', () => ({ ProjectsService: class {} }));
jest.mock('../project-activity.service', () => ({
  ProjectActivityService: class {},
  ProjectActivityKind: {
    PROJECT_UPDATED: 'project.updated',
    PROJECT_BRANCH_CREATED: 'project.branch_created',
    PROJECT_BRANCH_DELETED: 'project.branch_deleted',
  },
}));
jest.mock('../../entitlement/entitlement.service', () => ({ EntitlementService: class {} }));
jest.mock('../../../common/realtime/realtime-events.service', () => ({ RealtimeEventsService: class {} }));

import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { ProjectBranchService, previewBranchOf, describeIgnoredRestoreErrors } from './project-branch.service';

const parentRow = {
  id: 'parent',
  name: 'Shop',
  slug: 'shop',
  status: 'ACTIVE',
  databaseType: 'RELATIONAL',
  parentProjectId: null,
  teamId: 't1',
  dbHost: 'postgres',
  dbPort: 5432,
  dbUser: 'u_parent',
  dbPassword: 'pw_parent',
  dbName: 'db_parent',
};

const branchRow = {
  id: 'child',
  name: 'Shop [pr-42]',
  slug: 'shop-pr-42',
  status: 'ACTIVE',
  teamId: 't1',
  createdAt: new Date('2026-10-20T10:00:00Z'),
  dbHost: 'postgres',
  dbPort: 5432,
  dbUser: 'u_child',
  dbPassword: 'pw_child',
  dbName: 'db_child',
  parentProjectId: 'parent',
  branchName: 'pr-42',
  branchDataMode: 'schema',
  branchSyncStatus: 'pending',
  branchSyncError: null,
};

function fakes(overrides: { parent?: Partial<typeof parentRow> | null; live?: number; dedicated?: boolean; taken?: any } = {}) {
  const parent = overrides.parent === null ? null : { ...parentRow, ...(overrides.parent ?? {}) };
  const prisma = {
    project: {
      findUnique: jest.fn().mockResolvedValue(parent),
      count: jest.fn().mockResolvedValue(overrides.live ?? 0),
      findFirst: jest.fn().mockResolvedValue(overrides.taken ?? null),
      findMany: jest.fn().mockResolvedValue([]),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    projectInfrastructure: { findUnique: jest.fn().mockResolvedValue(overrides.dedicated ? { projectId: 'parent' } : null) },
    teamMember: { findMany: jest.fn().mockResolvedValue([{ userId: 'u1' }, { userId: 'u2' }]) },
  };
  const projectsService = {
    findOne: jest.fn().mockResolvedValue({ id: 'parent', teamId: 't1' }),
    create: jest.fn().mockResolvedValue(branchRow),
    ensureRlsBootstrap: jest.fn().mockResolvedValue({}),
    remove: jest.fn().mockResolvedValue({ message: 'Project deleted' }),
  };
  const entitlement = { assertCan: jest.fn().mockResolvedValue(undefined) };
  const activity = { append: jest.fn().mockResolvedValue(undefined) };
  const realtime = { publish: jest.fn().mockResolvedValue(undefined) };
  const svc = new ProjectBranchService(prisma as any, projectsService as any, entitlement as any, activity as any, realtime as any);
  return { svc, prisma, projectsService, entitlement, activity, realtime };
}

/** execFile that succeeds for every command unless `fail` matches the binary. */
function execOk(fail?: { cmd: string; code?: number; stderr?: string }) {
  execFileMock.mockImplementation((cmd: string, _args: string[], _opts: unknown, cb: (e: any, r?: any) => void) => {
    if (fail && cmd === fail.cmd) {
      cb(Object.assign(new Error(`${cmd} failed`), { code: fail.code ?? 1, stderr: fail.stderr ?? '' }));
    } else {
      cb(null, { stdout: '', stderr: '' });
    }
  });
}

const argsOf = (cmd: string): string[] => {
  const call = execFileMock.mock.calls.find((c) => c[0] === cmd);
  if (!call) throw new Error(`${cmd} was not run`);
  return call[1];
};

beforeEach(() => {
  jest.clearAllMocks();
  delete process.env.BRANCH_LIMIT_PER_PROJECT;
  delete process.env.BRANCH_MAX_DB_MB;
  execOk();
  clientQuery.mockResolvedValue({ rows: [{ bytes: String(50 * 1024 * 1024) }] });
});

describe('previewBranchOf', () => {
  it('is null for an ordinary project and the full shape for a branch', () => {
    expect(previewBranchOf({ parentProjectId: null, branchName: null })).toBeNull();
    expect(previewBranchOf({ ...branchRow, parent: { id: 'parent', name: 'Shop', slug: 'shop' } })).toEqual({
      parentProjectId: 'parent',
      parentName: 'Shop',
      parentSlug: 'shop',
      branchName: 'pr-42',
      dataMode: 'schema',
      syncStatus: 'pending',
      syncError: null,
    });
  });
});

describe('ProjectBranchService.createPreviewBranch — validation', () => {
  it.each(['Feature/X', '-a', 'a', 'x'.repeat(41), 'UPPER', 'with space'])('rejects the name %p', async (name) => {
    const { svc, projectsService } = fakes();
    await expect(svc.createPreviewBranch('parent', 'u1', { name })).rejects.toBeInstanceOf(BadRequestException);
    expect(projectsService.create).not.toHaveBeenCalled();
  });

  it('refuses a NoSQL parent, a branch of a branch, an inactive parent and a dedicated database', async () => {
    const cases: Array<[Record<string, unknown>, RegExp]> = [
      [{ parent: { databaseType: 'NOSQL' } }, /PostgreSQL projects only/],
      [{ parent: { parentProjectId: 'grand' } }, /cannot be branched again/],
      [{ parent: { status: 'PAUSED' } }, /active project/],
      [{ dedicated: true }, /dedicated compute size/],
    ];
    for (const [over, re] of cases) {
      const { svc, projectsService } = fakes(over as any);
      await expect(svc.createPreviewBranch('parent', 'u1', { name: 'pr-42' })).rejects.toThrow(re);
      expect(projectsService.create).not.toHaveBeenCalled();
    }
  });

  it('lets the plan entitlement refuse branching', async () => {
    const { svc, entitlement, projectsService } = fakes();
    entitlement.assertCan.mockRejectedValue(new ForbiddenException('Not included in your plan'));
    await expect(svc.createPreviewBranch('parent', 'u1', { name: 'pr-42' })).rejects.toBeInstanceOf(ForbiddenException);
    expect(entitlement.assertCan).toHaveBeenCalledWith('parent', 'project_branches');
    expect(projectsService.create).not.toHaveBeenCalled();
  });

  it('caps live branches per parent and ignores trashed or deactivated ones in the count', async () => {
    const { svc, prisma, projectsService } = fakes({ live: 3 });
    await expect(svc.createPreviewBranch('parent', 'u1', { name: 'pr-42' })).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.project.count.mock.calls[0][0].where).toEqual({
      parentProjectId: 'parent',
      status: { notIn: ['DELETED', 'DEACTIVATED'] },
    });
    expect(projectsService.create).not.toHaveBeenCalled();

    process.env.BRANCH_LIMIT_PER_PROJECT = '5';
    const more = fakes({ live: 3 });
    jest.spyOn(more.svc, 'populateBranch').mockResolvedValue(undefined);
    await expect(more.svc.createPreviewBranch('parent', 'u1', { name: 'pr-42' })).resolves.toBeDefined();
  });

  it('refuses a name that exists, including one still in the trash', async () => {
    const { svc } = fakes({ taken: { id: 'x', status: 'DELETED' } });
    await expect(svc.createPreviewBranch('parent', 'u1', { name: 'pr-42' })).rejects.toThrow(/trash/);
    const live = fakes({ taken: { id: 'x', status: 'ACTIVE' } });
    await expect(live.svc.createPreviewBranch('parent', 'u1', { name: 'pr-42' })).rejects.toThrow(/already exists/);
  });

  it('limits full-data branches by database size, measured on the parent', async () => {
    process.env.BRANCH_MAX_DB_MB = '10';
    const { svc, projectsService } = fakes();
    await expect(svc.createPreviewBranch('parent', 'u1', { name: 'pr-42', dataMode: 'full' })).rejects.toThrow(/schema-only/);
    expect(clientCtor).toHaveBeenCalledWith(expect.objectContaining({ database: 'db_parent', user: 'u_parent' }));
    expect(projectsService.create).not.toHaveBeenCalled();

    // Schema-only never looks at the size.
    const schema = fakes();
    jest.spyOn(schema.svc, 'populateBranch').mockResolvedValue(undefined);
    await schema.svc.createPreviewBranch('parent', 'u1', { name: 'pr-42' });
    expect(clientCtor).toHaveBeenCalledTimes(1);
  });
});

describe('ProjectBranchService.createPreviewBranch — happy path', () => {
  it('creates the child through ProjectsService as a BRANCH, logs on the parent and starts population', async () => {
    const { svc, projectsService, activity } = fakes();
    const populate = jest.spyOn(svc, 'populateBranch').mockResolvedValue(undefined);

    const out = await svc.createPreviewBranch('parent', 'u1', { name: 'pr-42', dataMode: 'full' });

    expect(projectsService.findOne).toHaveBeenCalledWith('parent', 'u1');
    expect(projectsService.create).toHaveBeenCalledWith(
      { name: 'Shop [pr-42]', description: 'Preview branch "pr-42" of Shop', teamId: 't1' },
      'u1',
      'BRANCH',
      { branch: { parentProjectId: 'parent', branchName: 'pr-42', dataMode: 'full' } },
    );
    expect(out.project).toEqual({
      id: 'child',
      name: 'Shop [pr-42]',
      slug: 'shop-pr-42',
      status: 'ACTIVE',
      teamId: 't1',
      createdAt: branchRow.createdAt,
    });
    expect(out.previewBranch).toMatchObject({ parentProjectId: 'parent', parentName: 'Shop', branchName: 'pr-42', syncStatus: 'pending' });
    expect((out as any).project.dbPassword).toBeUndefined();
    expect(activity.append).toHaveBeenCalledWith('parent', expect.objectContaining({ kind: 'project.branch_created' }));
    expect(populate).toHaveBeenCalledWith(expect.objectContaining({ id: 'parent' }), branchRow, 'full', 'u1');
  });
});

describe('ProjectBranchService.createPreviewBranch — async setup (#178, #297)', () => {
  it('answers with the PROVISIONING row and starts the copy only once the setup is ACTIVE', async () => {
    const { svc, projectsService } = fakes();
    const provisioning = { ...branchRow, status: 'PROVISIONING' };
    let onActive!: (id: string) => Promise<void>;
    (projectsService as any).isAsyncCreateEnabled = () => true;
    (projectsService as any).createBranchAsync = jest.fn(async (_dto: any, _u: string, _b: any, opts: any) => {
      onActive = opts.onActive;
      return provisioning;
    });
    const populate = jest.spyOn(svc, 'populateBranchById').mockResolvedValue(undefined);

    const out = await svc.createPreviewBranch('parent', 'u1', { name: 'pr-42' });
    expect(projectsService.create).not.toHaveBeenCalled();
    expect((projectsService as any).createBranchAsync).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Shop [pr-42]', teamId: 't1' }),
      'u1',
      { parentProjectId: 'parent', branchName: 'pr-42', dataMode: 'schema' },
      expect.objectContaining({ deadlineMs: 5 * 60_000 }),
    );
    expect(out.project.status).toBe('PROVISIONING');
    expect(populate).not.toHaveBeenCalled();

    await onActive('child');
    expect(populate).toHaveBeenCalledWith('parent', 'child', 'schema', 'u1');
  });

  it('copies into an ACTIVE branch from the parent as it is now', async () => {
    const { svc, prisma } = fakes();
    prisma.project.findUnique.mockImplementation(async ({ where }: any) => (where.id === 'parent' ? parentRow : branchRow));
    const populate = jest.spyOn(svc, 'populateBranch').mockResolvedValue(undefined);
    await svc.populateBranchById('parent', 'child', 'full', 'u1');
    expect(populate).toHaveBeenCalledWith(parentRow, branchRow, 'full', 'u1');
  });

  it('fails the copy and trashes the branch when the parent was deleted during the setup', async () => {
    const { svc, prisma, projectsService } = fakes();
    prisma.project.findUnique.mockImplementation(async ({ where }: any) =>
      where.id === 'parent' ? { ...parentRow, status: 'DELETED' } : branchRow,
    );
    const populate = jest.spyOn(svc, 'populateBranch');
    await svc.populateBranchById('parent', 'child', 'schema', 'u1');
    expect(populate).not.toHaveBeenCalled();
    expect(prisma.project.update).toHaveBeenCalledWith({
      where: { id: 'child' },
      data: { branchSyncStatus: 'failed', branchSyncError: expect.stringMatching(/parent project was deleted/) },
    });
    expect(projectsService.remove).toHaveBeenCalledWith('child', 'u1', expect.objectContaining({ reasonCode: 'parent_deleted' }));
  });
});

describe('describeIgnoredRestoreErrors (#177)', () => {
  it('stays neutral when every ignored error is an already-exists collision', () => {
    const stderr = 'pg_restore: error: could not execute query: ERROR:  schema "auth" already exists\n';
    expect(describeIgnoredRestoreErrors(stderr, 1)).toBe('');
  });

  it('stays neutral for "must be owner of extension" (the extension was installed before the restore)', () => {
    const stderr = [
      'pg_restore: error: could not execute query: ERROR:  must be owner of extension vector',
      'pg_restore: error: could not execute query: ERROR:  must be owner of extension pg_trgm',
    ].join('\n');
    expect(describeIgnoredRestoreErrors(stderr, 2)).toBe('');
  });

  it('still flags an extension that could not be created at all', () => {
    const stderr = 'pg_restore: error: could not execute query: ERROR:  permission denied to create extension "postgis"';
    expect(describeIgnoredRestoreErrors(stderr, 1)).toMatch(/^Partial copy/);
  });

  it('names objects that were not copied', () => {
    const stderr = [
      'pg_restore: error: could not execute query: ERROR:  type "public.vector" does not exist',
      'pg_restore: error: could not execute query: ERROR:  schema "auth" already exists',
    ].join('\n');
    const msg = describeIgnoredRestoreErrors(stderr, 2);
    expect(msg).toMatch(/^Partial copy/);
    expect(msg).toContain('type "public.vector" does not exist');
    expect(msg).not.toContain('"auth" already exists');
  });
});

describe('platform objects in a branch copy (#392)', () => {
  const lines = (...messages: string[]) =>
    messages.map((m) => `pg_restore: error: could not execute query: ERROR:  ${m}`).join('\n');

  it('treats the errors about the platform event trigger as harmless', () => {
    const stderr = lines(
      'must be owner of event trigger bf_rls_on_new_tables',
      'permission denied to create event trigger "bf_rls_on_new_tables"',
    );
    expect(describeIgnoredRestoreErrors(stderr, 2)).toBe('');
  });

  it('still reports any other event trigger', () => {
    const stderr = lines('permission denied to create event trigger "my_audit"');
    expect(describeIgnoredRestoreErrors(stderr, 1)).toMatch(/^Partial copy/);
  });

  it('leaves the platform schema out of the dump', async () => {
    const { svc } = fakes();
    await svc.populateBranch(parentRow, branchRow, 'schema', 'u1');
    expect(argsOf('pg_dump')).toContain('--exclude-schema=basefyio_internal');
  });
});

describe('ProjectBranchService.populateBranch', () => {
  beforeEach(() => {
    clientQuery.mockReset();
    clientQuery.mockResolvedValue({ rows: [] });
  });

  it('dumps the parent schema-only and restores it into the branch, then re-applies the RLS bootstrap', async () => {
    const { svc, prisma, projectsService, realtime, activity } = fakes();
    await svc.populateBranch(parentRow, branchRow, 'schema', 'u1');

    const dump = argsOf('pg_dump');
    expect(dump).toEqual(expect.arrayContaining(['--format=custom', '--no-owner', '--no-acl', '--schema-only']));
    expect(dump[dump.indexOf('--dbname') + 1]).toBe('db_parent');
    expect(dump[dump.indexOf('--username') + 1]).toBe('u_parent');

    const restore = argsOf('pg_restore');
    expect(restore).toEqual(expect.arrayContaining(['--no-owner', '--no-acl', '--clean', '--if-exists']));
    expect(restore[restore.indexOf('--dbname') + 1]).toBe('db_child');
    expect(restore[restore.indexOf('--username') + 1]).toBe('u_child');

    const dumpEnv = execFileMock.mock.calls.find((c) => c[0] === 'pg_dump')![2].env;
    const restoreEnv = execFileMock.mock.calls.find((c) => c[0] === 'pg_restore')![2].env;
    expect(dumpEnv.PGPASSWORD).toBe('pw_parent');
    expect(restoreEnv.PGPASSWORD).toBe('pw_child');

    expect(projectsService.ensureRlsBootstrap).toHaveBeenCalledWith('child');
    expect(prisma.project.update).toHaveBeenCalledWith({
      where: { id: 'child' },
      data: { branchSyncStatus: 'ready', branchSyncError: null },
    });
    expect(activity.append).toHaveBeenCalledWith('child', expect.objectContaining({ title: expect.stringMatching(/populated/) }));
    expect(realtime.publish).toHaveBeenCalledWith(expect.objectContaining({ entityType: 'project', action: 'updated', entityId: 'child', userIds: ['u1', 'u2'] }));
  });

  describe('extensions of the parent (#177)', () => {
    const envKeys = ['POSTGRES_HOST', 'POSTGRES_PORT', 'POSTGRES_USER', 'POSTGRES_PASSWORD'] as const;
    const saved: Record<string, string | undefined> = {};
    beforeEach(() => {
      for (const k of envKeys) saved[k] = process.env[k];
      process.env.POSTGRES_HOST = 'postgres';
      process.env.POSTGRES_PORT = '5432';
      process.env.POSTGRES_USER = 'admin_su';
      process.env.POSTGRES_PASSWORD = 'pw_admin';
    });
    afterEach(() => {
      for (const k of envKeys) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
    });

    it('creates the allowed extensions in the branch as the admin login before restoring, and stays ready', async () => {
      clientQuery.mockImplementation(async (sql: string) =>
        /pg_extension/.test(sql) ? { rows: [{ extname: 'vector' }, { extname: 'pg_trgm' }] } : { rows: [] },
      );
      const { svc, prisma } = fakes();
      await svc.populateBranch(parentRow, branchRow, 'schema', 'u1');
      const created = clientQuery.mock.calls.map((c) => c[0]).filter((q: string) => /CREATE EXTENSION/.test(q));
      expect(created).toEqual(['CREATE EXTENSION IF NOT EXISTS "vector"', 'CREATE EXTENSION IF NOT EXISTS "pg_trgm"']);
      const branchLogin = clientCtor.mock.calls.map((c) => c[0]).find((o: any) => o.database === 'db_child');
      expect(branchLogin).toMatchObject({ user: 'admin_su', password: 'pw_admin' });
      expect(prisma.project.update.mock.calls[0][0].data.branchSyncStatus).toBe('ready');
    });

    it('marks the branch partial and names an extension that could not be created', async () => {
      clientQuery.mockImplementation(async (sql: string) => {
        if (/pg_extension/.test(sql)) return { rows: [{ extname: 'vector' }] };
        if (/CREATE EXTENSION/.test(sql)) throw new Error('could not open extension control file');
        return { rows: [] };
      });
      const { svc, prisma } = fakes();
      await svc.populateBranch(parentRow, branchRow, 'schema', 'u1');
      const data = prisma.project.update.mock.calls[0][0].data;
      expect(data.branchSyncStatus).toBe('partial');
      expect(data.branchSyncError).toMatch(/^Partial copy: extension "vector" could not be created/);
    });

    it('marks the branch partial when pg_restore skipped real objects', async () => {
      execOk({ cmd: 'pg_restore', code: 1, stderr: 'pg_restore: error: could not execute query: ERROR:  type "public.foo" does not exist\npg_restore: warning: errors ignored on restore: 1\n' });
      const { svc, prisma } = fakes();
      await svc.populateBranch(parentRow, branchRow, 'schema', 'u1');
      expect(prisma.project.update.mock.calls[0][0].data.branchSyncStatus).toBe('partial');
    });
  });

  it('copies data too in full mode', async () => {
    const { svc } = fakes();
    await svc.populateBranch(parentRow, branchRow, 'full', 'u1');
    expect(argsOf('pg_dump')).not.toContain('--schema-only');
  });

  it('treats pg_restore exit 1 with harmless ignored errors as plainly ready', async () => {
    execOk({ cmd: 'pg_restore', code: 1, stderr: 'pg_restore: warning: errors ignored on restore: 2\n' });
    const { svc, prisma } = fakes();
    await svc.populateBranch(parentRow, branchRow, 'schema', 'u1');
    const data = prisma.project.update.mock.calls[0][0].data;
    expect(data.branchSyncStatus).toBe('ready');
    expect(String(data.branchSyncError ?? '')).not.toMatch(/pg_restore/);
  });

  it('marks the branch failed when pg_dump or pg_restore really fail', async () => {
    execOk({ cmd: 'pg_dump', code: 1, stderr: 'pg_dump: error: connection refused' });
    const a = fakes();
    await a.svc.populateBranch(parentRow, branchRow, 'schema', 'u1');
    expect(a.prisma.project.update.mock.calls[0][0].data).toMatchObject({
      branchSyncStatus: 'failed',
      branchSyncError: expect.stringMatching(/pg_dump failed/),
    });
    expect(a.projectsService.ensureRlsBootstrap).not.toHaveBeenCalled();

    execOk({ cmd: 'pg_restore', code: 2, stderr: 'pg_restore: error: could not connect' });
    const b = fakes();
    await b.svc.populateBranch(parentRow, branchRow, 'schema', 'u1');
    expect(b.prisma.project.update.mock.calls[0][0].data).toMatchObject({
      branchSyncStatus: 'failed',
      branchSyncError: expect.stringMatching(/pg_restore failed/),
    });
  });

  it('bounds pg_dump and pg_restore and names a copy that ran out of time', async () => {
    process.env.BRANCH_COPY_TIMEOUT_MS = String(2 * 60_000);
    try {
      const { svc, prisma } = fakes();
      execFileMock.mockImplementation((cmd: string, _a: string[], _o: unknown, cb: (e: any, r?: any) => void) =>
        cmd === 'pg_restore'
          ? cb(Object.assign(new Error('killed'), { killed: true, signal: 'SIGTERM', code: null, stderr: '' }))
          : cb(null, { stdout: '', stderr: '' }),
      );
      await svc.populateBranch(parentRow, branchRow, 'schema', 'u1');
      expect(execFileMock.mock.calls.find((c) => c[0] === 'pg_dump')![2].timeout).toBe(120_000);
      expect(execFileMock.mock.calls.find((c) => c[0] === 'pg_restore')![2].timeout).toBe(120_000);
      expect(prisma.project.update.mock.calls[0][0].data).toEqual({
        branchSyncStatus: 'failed',
        branchSyncError: 'pg_restore did not finish within 2 minutes',
      });
    } finally {
      delete process.env.BRANCH_COPY_TIMEOUT_MS;
    }
  });

  it('labels a tool stopped for too much output as a failure, not a timeout', async () => {
    const { svc, prisma } = fakes();
    execFileMock.mockImplementation((cmd: string, _a: string[], _o: unknown, cb: (e: any, r?: any) => void) =>
      cmd === 'pg_dump'
        ? cb(Object.assign(new Error('stdout maxBuffer length exceeded'), { killed: true, signal: 'SIGTERM', code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER', stderr: '' }))
        : cb(null, { stdout: '', stderr: '' }),
    );
    await svc.populateBranch(parentRow, branchRow, 'schema', 'u1');
    const data = prisma.project.update.mock.calls[0][0].data;
    expect(data.branchSyncStatus).toBe('failed');
    expect(data.branchSyncError).toMatch(/^pg_dump failed: .*maxBuffer/);
    expect(data.branchSyncError).not.toMatch(/did not finish within/);
  });

  describe('pg_dump login (row security)', () => {
    const envKeys = ['POSTGRES_HOST', 'POSTGRES_PORT', 'POSTGRES_USER', 'POSTGRES_PASSWORD'] as const;
    const saved: Record<string, string | undefined> = {};
    beforeEach(() => {
      for (const k of envKeys) saved[k] = process.env[k];
      process.env.POSTGRES_HOST = 'postgres';
      process.env.POSTGRES_PORT = '5432';
      process.env.POSTGRES_USER = 'admin_su';
      process.env.POSTGRES_PASSWORD = 'pw_admin';
    });
    afterEach(() => {
      for (const k of envKeys) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
    });
    const envOf = (cmd: string) => execFileMock.mock.calls.find((c) => c[0] === cmd)![2].env;

    it.each(['schema', 'full'] as const)('dumps a shared-cluster parent as the admin login (%s)', async (mode) => {
      const { svc } = fakes();
      await svc.populateBranch(parentRow, branchRow, mode, 'u1');
      const dump = argsOf('pg_dump');
      expect(dump[dump.indexOf('--username') + 1]).toBe('admin_su');
      expect(envOf('pg_dump').PGPASSWORD).toBe('pw_admin');
      const restore = argsOf('pg_restore');
      expect(restore[restore.indexOf('--username') + 1]).toBe('u_child');
      expect(envOf('pg_restore').PGPASSWORD).toBe('pw_child');
      expect(restore).toEqual(expect.arrayContaining(['--no-owner', '--no-acl']));
    });

    it('keeps the project login for a parent on a different host', async () => {
      const { svc } = fakes();
      await svc.populateBranch({ ...parentRow, dbHost: 'db.other.example' }, branchRow, 'full', 'u1');
      const dump = argsOf('pg_dump');
      expect(dump[dump.indexOf('--host') + 1]).toBe('db.other.example');
      expect(dump[dump.indexOf('--username') + 1]).toBe('u_parent');
      expect(envOf('pg_dump').PGPASSWORD).toBe('pw_parent');
      expect(envOf('pg_restore').PGPASSWORD).toBe('pw_child');
    });

    it('stores a failure reason that contains neither password', async () => {
      execOk({ cmd: 'pg_dump', code: 1, stderr: 'pg_dump: error: password authentication failed pw_admin pw_parent' });
      const { svc, prisma } = fakes();
      await svc.populateBranch(parentRow, branchRow, 'full', 'u1');
      const data = prisma.project.update.mock.calls[0][0].data;
      expect(data.branchSyncStatus).toBe('failed');
      expect(data.branchSyncError).toMatch(/pg_dump failed/);
      expect(data.branchSyncError).not.toContain('pw_admin');
      expect(data.branchSyncError).not.toContain('pw_parent');
    });
  });
});

describe('ProjectBranchService — list, delete, stale sweep', () => {
  it('lists live branches of the parent only', async () => {
    const { svc, prisma } = fakes();
    prisma.project.findMany.mockResolvedValue([{ ...branchRow, branchSyncStatus: 'ready' }]);
    const out = await svc.listPreviewBranches('parent', 'u1');
    expect(prisma.project.findMany.mock.calls[0][0].where).toEqual({ parentProjectId: 'parent', status: { not: 'DELETED' } });
    expect(out).toEqual([
      expect.objectContaining({ id: 'child', branchName: 'pr-42', dataMode: 'schema', syncStatus: 'ready', createdAt: '2026-10-20T10:00:00.000Z' }),
    ]);
    // A ready branch reports its setup as done.
    expect(out[0].setup).toMatchObject({ status: 'ACTIVE', error: null });
    expect(out[0].setup.steps.every((s) => s.state === 'done')).toBe(true);
  });

  it('lists a branch whose setup failed with the reason, and one being set up with its steps', async () => {
    const { svc, prisma } = fakes();
    const state = {
      version: 1,
      startedAt: '2026-12-19T10:00:00.000Z',
      attempt: 1,
      steps: { database: { state: 'done' }, authentication: { state: 'running' }, api: { state: 'pending' } },
    };
    prisma.project.findMany.mockResolvedValue([
      { ...branchRow, id: 'a', status: 'PROVISIONING', provisioningState: state, provisioningError: null },
      { ...branchRow, id: 'b', status: 'FAILED', provisioningState: state, provisioningError: 'Branch setup did not finish within 5 minute(s).' },
    ]);
    const [a, b] = await svc.listPreviewBranches('parent', 'u1');
    expect(a.setup.steps.map((s) => s.state)).toEqual(['done', 'running', 'pending']);
    expect(a.setup.startedAt).toBe('2026-12-19T10:00:00.000Z');
    expect(b.setup).toMatchObject({ status: 'FAILED', error: 'Branch setup did not finish within 5 minute(s).' });
  });

  it('deletes through the ordinary project trash and frees the branch name', async () => {
    const { svc, prisma, projectsService, activity } = fakes({ taken: { id: 'child', name: 'Shop [pr-42]', branchName: 'pr-42' } });
    const out = await svc.deletePreviewBranch('parent', 'child', 'u1');
    expect(projectsService.remove).toHaveBeenCalledWith('child', 'u1', {
      reasonCode: 'preview_branch_deleted',
      reasonLabel: 'Preview branch deleted',
    });
    expect(prisma.project.update.mock.calls[0][0].data.branchName).toMatch(/^pr-42_del\d+$/);
    expect(activity.append).toHaveBeenCalledWith('parent', expect.objectContaining({ kind: 'project.branch_deleted' }));
    expect(out.message).toMatch(/trash/);
  });

  it('refuses to delete a project that is not a branch of this parent', async () => {
    const { svc, projectsService } = fakes({ taken: null });
    await expect(svc.deletePreviewBranch('parent', 'other', 'u1')).rejects.toBeInstanceOf(NotFoundException);
    expect(projectsService.remove).not.toHaveBeenCalled();
  });

  it('fails branches left pending by a restart', async () => {
    const { svc, prisma } = fakes();
    prisma.project.updateMany.mockResolvedValue({ count: 2 });
    expect(await svc.failStaleBranchSyncs()).toBe(2);
    const args = prisma.project.updateMany.mock.calls[0][0];
    expect(args.where.branchSyncStatus).toBe('pending');
    expect(args.where.createdAt.lt).toBeInstanceOf(Date);
    expect(args.data).toMatchObject({ branchSyncStatus: 'failed' });
  });

  it('marks the copy it is running as interrupted when the process stops, and nothing else', async () => {
    const { svc, prisma } = fakes();
    await svc.onModuleDestroy();
    expect(prisma.project.updateMany).not.toHaveBeenCalled();

    let dumpStarted!: () => void;
    const started = new Promise<void>((r) => (dumpStarted = r));
    let finishDump!: () => void;
    execFileMock.mockImplementation((cmd: string, _a: string[], _o: unknown, cb: (e: any, r?: any) => void) => {
      if (cmd !== 'pg_dump') return cb(null, { stdout: '', stderr: '' });
      finishDump = () => cb(null, { stdout: '', stderr: '' });
      dumpStarted();
    });
    const copy = svc.populateBranch(parentRow, branchRow, 'schema', 'u1');
    await started;
    await svc.onModuleDestroy();
    expect(prisma.project.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['child'] }, branchSyncStatus: 'pending' },
      data: { branchSyncStatus: 'failed', branchSyncError: expect.stringMatching(/interrupted.*Reset/) },
    });
    finishDump();
    await copy;
    prisma.project.updateMany.mockClear();
    await svc.onModuleDestroy();
    expect(prisma.project.updateMany).not.toHaveBeenCalled();
  });
});
