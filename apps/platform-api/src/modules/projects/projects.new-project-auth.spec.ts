import { NEW_PROJECT_AUTH_CONFIG } from './project-auth-config.service';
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
});
