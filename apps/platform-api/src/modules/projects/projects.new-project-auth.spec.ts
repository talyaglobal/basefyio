import { NEW_PROJECT_AUTH_CONFIG, ProjectAuthConfigService } from './project-auth-config.service';
import { ProjectsService } from './projects.service';

describe('password rule of a new project (#319)', () => {
  const run = async (plan: Record<string, unknown>) => {
    const prisma = { projectAuthConfig: { create: jest.fn().mockResolvedValue({}) } };
    const svc: any = Object.create(ProjectsService.prototype);
    Object.assign(svc, {
      prisma,
      logger: { log: jest.fn(), warn: jest.fn() },
      activity: { append: jest.fn() },
      publishProjectEvent: jest.fn().mockResolvedValue(undefined),
      pgbouncer: { regenerateConfig: jest.fn().mockResolvedValue(undefined) },
    });
    const timer = { step: (_: string, fn: () => unknown) => fn() };
    await svc.finishProjectCreate({ databaseType: 'RELATIONAL', userId: 'u', ...plan }, { id: 'p1', name: 'n', slug: 's', teamId: 't' }, {}, timer, { publishCreated: true });
    return prisma.projectAuthConfig.create;
  };

  it('asks for at least 8 characters on a new project', async () => {
    const create = await run({});
    expect(create).toHaveBeenCalledWith({ data: { projectId: 'p1', ...NEW_PROJECT_AUTH_CONFIG } });
    expect(NEW_PROJECT_AUTH_CONFIG.minPasswordLength).toBe(8);
  });

  it('writes nothing for a preview branch', async () => {
    expect(await run({ branch: { parentProjectId: 'p0' } })).not.toHaveBeenCalled();
  });

  it('an older project with no stored row still resolves to 6, not 8 (#419)', async () => {
    const create = jest.fn(async ({ data }: any) => data);
    const prisma = { projectAuthConfig: { findUnique: jest.fn().mockResolvedValue(null), create } };
    const svc = new ProjectAuthConfigService(prisma as any, {} as any);
    expect((await svc.getOrCreate('old')).minPasswordLength).toBe(6);
    expect((await svc.getRaw('old')).minPasswordLength).toBe(6);
  });

  it('an older project keeps the value it stored', async () => {
    const prisma = { projectAuthConfig: { findUnique: jest.fn().mockResolvedValue({ minPasswordLength: 6 }), create: jest.fn() } };
    const svc = new ProjectAuthConfigService(prisma as any, {} as any);
    expect((await svc.getOrCreate('old')).minPasswordLength).toBe(6);
    expect(prisma.projectAuthConfig.create).not.toHaveBeenCalled();
  });
});
