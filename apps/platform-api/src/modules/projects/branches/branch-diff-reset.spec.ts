jest.mock('pg', () => ({ Client: jest.fn(), Pool: jest.fn() }));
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

import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { ProjectBranchService } from './project-branch.service';
import { DIFF_CATEGORIES, SchemaSnapshot, diffSchemas, readSchemaSnapshot } from './branch-schema-diff';

function snap(partial: Partial<SchemaSnapshot>): SchemaSnapshot {
  const s = {} as SchemaSnapshot;
  for (const c of DIFF_CATEGORIES) s[c] = partial[c] ?? [];
  return s;
}

describe('diffSchemas', () => {
  it('names what the branch added, lacks and changed', () => {
    const parent = snap({
      tables: [{ key: 'public.a', definition: 'x' }, { key: 'public.gone', definition: 'x' }],
      columns: [{ key: 'public.a.id', definition: 'integer NOT NULL' }],
    });
    const branch = snap({
      tables: [{ key: 'public.a', definition: 'x' }, { key: 'public.new', definition: 'x' }],
      columns: [{ key: 'public.a.id', definition: 'bigint NOT NULL' }],
    });
    const d = diffSchemas(parent, branch);
    expect(d.identical).toBe(false);
    expect(d.categories.tables.added.map((o) => o.key)).toEqual(['public.new']);
    expect(d.categories.tables.removed.map((o) => o.key)).toEqual(['public.gone']);
    expect(d.categories.columns.changed).toEqual([
      { key: 'public.a.id', parent: 'integer NOT NULL', branch: 'bigint NOT NULL' },
    ]);
    expect(d.summary).toEqual({ added: 1, removed: 1, changed: 1 });
  });

  it('ignores whitespace-only differences', () => {
    const a = snap({ functions: [{ key: 'public.f()', definition: 'select  1\n' }] });
    const b = snap({ functions: [{ key: 'public.f()', definition: 'select 1' }] });
    expect(diffSchemas(a, b).identical).toBe(true);
  });

  it('reads every category through the given client', async () => {
    const query = jest.fn().mockResolvedValue({ rows: [{ key: 'k', definition: null }] });
    const s = await readSchemaSnapshot({ query });
    expect(query).toHaveBeenCalledTimes(DIFF_CATEGORIES.length);
    expect(s.tables).toEqual([{ key: 'k', definition: '' }]);
  });
});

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
  dbUser: 'u',
  dbPassword: 'p',
  dbName: 'd',
};

function fakes(child: Record<string, unknown> | null) {
  const prisma = {
    project: {
      findFirst: jest.fn().mockResolvedValue(child),
      findUnique: jest.fn().mockResolvedValue(parentRow),
      update: jest.fn().mockResolvedValue({}),
    },
    projectInfrastructure: { findUnique: jest.fn().mockResolvedValue(null) },
  };
  const projectsService = {
    findOne: jest.fn().mockResolvedValue({ id: 'parent' }),
    assertSetupSettled: jest.fn().mockResolvedValue(undefined),
    assertAuthHealthy: jest.fn().mockResolvedValue(undefined),
  };
  const entitlement = { assertCan: jest.fn().mockResolvedValue(undefined) };
  const activity = { append: jest.fn().mockResolvedValue(undefined) };
  const queries: string[] = [];
  const projectDb = {
    withProjectDb: jest.fn(async (id: string, _u: string, fn: (c: any) => Promise<unknown>) =>
      fn({
        query: async (sql: string) => {
          queries.push(`${id}:${sql.trim().split(/\s+/).slice(0, 2).join(' ')}`);
          if (/^(BEGIN|ROLLBACK)/.test(sql)) return { rows: [] };
          return { rows: id === 'child' && /pg_class c JOIN/.test(sql) && /relkind IN \('r', 'p'\)/.test(sql) ? [{ key: 'public.extra', definition: 'x' }] : [] };
        },
      }),
    ),
  };
  const svc = new ProjectBranchService(
    prisma as any,
    projectsService as any,
    entitlement as any,
    activity as any,
    {} as any,
    projectDb as any,
  );
  return { svc, prisma, projectDb, queries, activity };
}

const child = { id: 'child', status: 'ACTIVE', branchSyncStatus: 'ready', branchName: 'pr-42', branchDataMode: 'schema' };

describe('ProjectBranchService.schemaDiff', () => {
  it('reads both sides in read-only transactions and reports the branch-only table', async () => {
    const { svc, queries } = fakes(child);
    const d = await svc.schemaDiff('parent', 'child', 'u1');
    expect(d.categories.tables.added.map((o) => o.key)).toEqual(['public.extra']);
    expect(queries).toContain('parent:BEGIN READ');
    expect(queries).toContain('child:BEGIN READ');
    expect(queries.filter((q) => /^(parent|child):(INSERT|UPDATE|DELETE|CREATE|DROP|ALTER)/i.test(q))).toEqual([]);
  });

  it('refuses a branch that is not a child of this project', async () => {
    const { svc } = fakes(null);
    await expect(svc.schemaDiff('parent', 'other', 'u1')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('refuses while the branch is still copying', async () => {
    const { svc } = fakes({ ...child, branchSyncStatus: 'pending' });
    await expect(svc.schemaDiff('parent', 'child', 'u1')).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('ProjectBranchService.resetPreviewBranch', () => {
  it('needs the branch name typed to confirm and touches nothing otherwise', async () => {
    const { svc } = fakes(child);
    const del = jest.spyOn(svc, 'deletePreviewBranch');
    await expect(svc.resetPreviewBranch('parent', 'child', 'u1', 'nope')).rejects.toBeInstanceOf(BadRequestException);
    expect(del).not.toHaveBeenCalled();
  });

  it('refuses before deleting when the parent cannot be branched', async () => {
    const { svc, prisma } = fakes(child);
    prisma.project.findUnique.mockResolvedValue({ ...parentRow, status: 'PAUSED' });
    const del = jest.spyOn(svc, 'deletePreviewBranch');
    await expect(svc.resetPreviewBranch('parent', 'child', 'u1', 'pr-42')).rejects.toBeInstanceOf(BadRequestException);
    expect(del).not.toHaveBeenCalled();
  });

  it('trashes the branch and creates it again with the same name and mode', async () => {
    const { svc } = fakes({ ...child, branchDataMode: 'full' });
    jest.spyOn(svc as any, 'databaseSize').mockResolvedValue(1024);
    const del = jest.spyOn(svc, 'deletePreviewBranch').mockResolvedValue({ message: 'ok' });
    const create = jest
      .spyOn(svc, 'createPreviewBranch')
      .mockResolvedValue({ project: { id: 'new' }, previewBranch: null } as any);
    const res = await svc.resetPreviewBranch('parent', 'child', 'u1', ' pr-42 ');
    expect(del).toHaveBeenCalledWith('parent', 'child', 'u1');
    // A new branch that fails later in the background still says where the old one is.
    expect(create).toHaveBeenCalledWith('parent', 'u1', { name: 'pr-42', dataMode: 'full' }, {
      failureNote: expect.stringMatching(/"pr-42" is in the trash and can be restored for 24 hours/),
    });
    expect(del.mock.invocationCallOrder[0]).toBeLessThan(create.mock.invocationCallOrder[0]);
    expect(res.previousBranchId).toBe('child');
  });
});

describe('ProjectBranchService.resetPreviewBranch — a create that cannot start (#178)', () => {
  it('says where the old branch is instead of failing silently', async () => {
    const { svc } = fakes(child);
    jest.spyOn(svc, 'deletePreviewBranch').mockResolvedValue({ message: 'ok' });
    jest.spyOn(svc, 'createPreviewBranch').mockRejectedValue(new Error('Keycloak is unavailable'));
    await expect(svc.resetPreviewBranch('parent', 'child', 'u1', 'pr-42')).rejects.toThrow(
      /Keycloak is unavailable.*"pr-42" is in the trash and can be restored for 24 hours/,
    );
  });

  it('never repeats a raw cause: connection strings and passwords are scrubbed', async () => {
    const { svc } = fakes(child);
    jest.spyOn(svc, 'deletePreviewBranch').mockResolvedValue({ message: 'ok' });
    jest
      .spyOn(svc, 'createPreviewBranch')
      .mockRejectedValue(new Error('connect failed postgres://admin:s3cret@db:5432/x password=s3cret\nstack line'));
    const err = await svc.resetPreviewBranch('parent', 'child', 'u1', 'pr-42').catch((e) => e);
    expect(err.message).not.toContain('s3cret');
    expect(err.message).not.toContain('stack line');
    expect(err.message).toMatch(/\[connection\]/);
  });
});

describe('ProjectBranchService.retryPreviewBranch (#297)', () => {
  function withRemove(row: Record<string, unknown> | null) {
    const f = fakes(row);
    (f.svc as any).projectsService.remove = jest.fn().mockResolvedValue({ message: 'Project deleted' });
    return f;
  }

  it('waits while a deadline-failed attempt may still run, touching nothing (deadline then retry)', async () => {
    const { svc } = withRemove({ ...child, status: 'FAILED' });
    const ps = (svc as any).projectsService;
    ps.assertSetupSettled.mockRejectedValue(new ConflictException('Try again in 420 seconds.'));
    const create = jest.spyOn(svc, 'createPreviewBranch');
    await expect(svc.retryPreviewBranch('parent', 'child', 'u1')).rejects.toThrow(/420 seconds/);
    expect(ps.remove).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it('runs the parent and auth checks before removing the failed row', async () => {
    const parentDown = withRemove({ ...child, status: 'FAILED' });
    parentDown.prisma.project.findUnique.mockResolvedValue({ ...parentRow, status: 'PAUSED' });
    await expect(parentDown.svc.retryPreviewBranch('parent', 'child', 'u1')).rejects.toBeInstanceOf(BadRequestException);
    expect((parentDown.svc as any).projectsService.remove).not.toHaveBeenCalled();

    const authDown = withRemove({ ...child, status: 'FAILED' });
    (authDown.svc as any).projectsService.assertAuthHealthy.mockRejectedValue(new Error('Keycloak is unavailable'));
    await expect(authDown.svc.retryPreviewBranch('parent', 'child', 'u1')).rejects.toThrow(/Keycloak/);
    expect((authDown.svc as any).projectsService.remove).not.toHaveBeenCalled();
  });

  it('two concurrent retries create the branch once; the second is refused', async () => {
    const { svc } = withRemove({ ...child, status: 'FAILED' });
    const ps = (svc as any).projectsService;
    ps.remove
      .mockResolvedValueOnce({ message: 'Project deleted' })
      .mockRejectedValueOnce(new ConflictException('This project was already removed or is being set up again.'));
    const create = jest
      .spyOn(svc, 'createPreviewBranch')
      .mockResolvedValue({ project: { id: 'new', status: 'PROVISIONING' }, previewBranch: null } as any);
    const results = await Promise.allSettled([
      svc.retryPreviewBranch('parent', 'child', 'u1'),
      svc.retryPreviewBranch('parent', 'child', 'u1'),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('removes the failed row and creates the branch again under the same name and mode', async () => {
    const { svc } = withRemove({ ...child, status: 'FAILED', branchDataMode: 'full' });
    const size = jest.spyOn(svc as any, 'databaseSize').mockResolvedValue(1024);
    const create = jest
      .spyOn(svc, 'createPreviewBranch')
      .mockResolvedValue({ project: { id: 'new', status: 'PROVISIONING' }, previewBranch: null } as any);
    const res = await svc.retryPreviewBranch('parent', 'child', 'u1');
    const remove = (svc as any).projectsService.remove as jest.Mock;
    expect(remove).toHaveBeenCalledWith('child', 'u1', expect.objectContaining({ reasonCode: 'preview_branch_retry' }));
    expect(create).toHaveBeenCalledWith('parent', 'u1', { name: 'pr-42', dataMode: 'full' });
    expect(size).toHaveBeenCalled();
    expect(remove.mock.invocationCallOrder[0]).toBeLessThan(create.mock.invocationCallOrder[0]);
    expect(res.previousBranchId).toBe('child');
  });

  it.each([
    ['PROVISIONING', /still being set up/],
    ['ACTIVE', /use Reset/],
  ])('refuses a branch that is %s and touches nothing', async (status, re) => {
    const { svc } = withRemove({ ...child, status });
    const create = jest.spyOn(svc, 'createPreviewBranch');
    await expect(svc.retryPreviewBranch('parent', 'child', 'u1')).rejects.toThrow(re);
    expect((svc as any).projectsService.remove).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it('only finds branches of this parent (another project id is a 404)', async () => {
    const { svc, prisma } = withRemove(null);
    await expect(svc.retryPreviewBranch('parent', 'other', 'u1')).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.project.findFirst.mock.calls[0][0].where).toMatchObject({ id: 'other', parentProjectId: 'parent' });
    expect((svc as any).projectsService.findOne).toHaveBeenCalledWith('parent', 'u1');
  });
});
