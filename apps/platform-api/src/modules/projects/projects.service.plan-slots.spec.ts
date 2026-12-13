import { QuotaExceededException, QuotaService } from '../billing/quota.service';
import { ProjectsService } from './projects.service';

/**
 * #298: a Free organization reached "3 of 2" through Move to team, and then a
 * deactivate/activate cycle passed the check because the cached projectCount
 * had drifted. Every path that adds an active project to a team now goes
 * through QuotaService.assertCanCreateProject, which counts live rows.
 */

function quotaWith(maxProjects: number | null, liveCount: number, cachedCount = 0) {
  const prisma = {
    subscription: {
      findUnique: jest.fn().mockResolvedValue({ plan: { maxProjects, displayName: 'Free' } }),
    },
    project: { count: jest.fn().mockResolvedValue(liveCount) },
  };
  const usage = { getTeamUsage: jest.fn().mockResolvedValue({ projectCount: cachedCount }) };
  return { quota: new QuotaService(prisma as any, usage as any), prisma };
}

describe('QuotaService.assertCanCreateProject counts live projects', () => {
  it('refuses when the live count is at the limit even if the cached counter is lower', async () => {
    const { quota } = quotaWith(2, 2, 1);
    await expect(quota.assertCanCreateProject('t1')).rejects.toThrow(QuotaExceededException);
  });

  it('allows when the live count is below the limit', async () => {
    const { quota, prisma } = quotaWith(2, 1, 5);
    await expect(quota.assertCanCreateProject('t1')).resolves.toBeUndefined();
    expect(prisma.project.count).toHaveBeenCalledWith({
      where: {
        teamId: 't1',
        status: { notIn: ['DELETED', 'DEACTIVATED'] },
        // A project a team member deactivated holds no slot (#406); one the idle sweep put to sleep does.
        NOT: { status: 'PAUSED', deactivatedAt: { not: null } },
        parentProjectId: null,
      },
    });
  });

  it('never counts when the plan has no project limit', async () => {
    const { quota, prisma } = quotaWith(null, 99);
    await expect(quota.assertCanCreateProject('t1')).resolves.toBeUndefined();
    expect(prisma.project.count).not.toHaveBeenCalled();
  });

  it('answers 402', async () => {
    const { quota } = quotaWith(2, 3);
    await quota.assertCanCreateProject('t1').catch((e) => expect(e.getStatus()).toBe(402));
  });
});

function buildMove(project: Record<string, unknown>) {
  const prisma = {
    teamMember: { findUnique: jest.fn().mockResolvedValue({ role: 'OWNER' }) },
    project: { update: jest.fn().mockResolvedValue({}) },
  };
  const quota = { assertCanCreateProject: jest.fn().mockResolvedValue(undefined) };
  const usageService = { recalculateTeamUsage: jest.fn().mockResolvedValue(undefined) };
  const svc = Object.create(ProjectsService.prototype) as any;
  Object.assign(svc, {
    prisma,
    quota,
    usageService,
    activity: { append: jest.fn().mockResolvedValue(undefined) },
    logger: { log: jest.fn(), warn: jest.fn(), error: jest.fn() },
  });
  svc.findOne = jest.fn().mockResolvedValue({ id: 'p1', name: 'qa', teamId: 'src', ...project });
  return { svc: svc as ProjectsService, prisma, quota, usageService };
}

describe('ProjectsService.moveToTeam enforces the target plan', () => {
  it('refuses with 402 when the target organization is full, and moves nothing', async () => {
    const { svc, prisma, quota } = buildMove({ status: 'ACTIVE', parentProjectId: null });
    quota.assertCanCreateProject.mockRejectedValueOnce(new QuotaExceededException('full', 'projects'));
    const err = await svc.moveToTeam('p1', 'dst', 'u1').catch((e) => e);
    expect(err).toBeInstanceOf(QuotaExceededException);
    expect(err.message).toMatch(/target organization's project limit/);
    expect(quota.assertCanCreateProject).toHaveBeenCalledWith('dst');
    expect(prisma.project.update).not.toHaveBeenCalled();
  });

  it('checks a sleeping (PAUSED) project too: it keeps its slot', async () => {
    const { svc, quota } = buildMove({ status: 'PAUSED', parentProjectId: null });
    await svc.moveToTeam('p1', 'dst', 'u1');
    expect(quota.assertCanCreateProject).toHaveBeenCalledWith('dst');
  });

  it('moves a project a team member deactivated without a slot check (#406)', async () => {
    const { svc, quota } = buildMove({ status: 'PAUSED', deactivatedAt: new Date(), parentProjectId: null });
    await svc.moveToTeam('p1', 'dst', 'u1');
    expect(quota.assertCanCreateProject).not.toHaveBeenCalled();
  });

  it('moves a deactivated project without a slot check, and recalculates both teams', async () => {
    const { svc, prisma, quota, usageService } = buildMove({ status: 'DEACTIVATED', parentProjectId: null });
    await svc.moveToTeam('p1', 'dst', 'u1');
    expect(quota.assertCanCreateProject).not.toHaveBeenCalled();
    expect(prisma.project.update).toHaveBeenCalled();
    expect(usageService.recalculateTeamUsage).toHaveBeenCalledWith('src');
    expect(usageService.recalculateTeamUsage).toHaveBeenCalledWith('dst');
  });
});

describe('ProjectsService.restore enforces the plan', () => {
  it('refuses with 402 before touching the database when the team is full', async () => {
    const prisma = {
      project: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'p1',
          teamId: 't1',
          status: 'DELETED',
          parentProjectId: null,
          name: 'qa_deleted',
          slug: 'qa_deleted',
        }),
        findFirst: jest.fn(),
        update: jest.fn(),
      },
    };
    const quota = {
      assertCanCreateProject: jest.fn().mockRejectedValue(new QuotaExceededException('full', 'projects')),
    };
    const svc = Object.create(ProjectsService.prototype) as any;
    Object.assign(svc, { prisma, quota, logger: { log: jest.fn(), warn: jest.fn() } });
    svc.assertCanManageDeleted = jest.fn().mockResolvedValue(undefined);
    const err = await svc.restore('p1', 'u1').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(QuotaExceededException);
    expect((err as Error).message).toMatch(/Restoring this project would exceed/);
    expect(prisma.project.findFirst).not.toHaveBeenCalled();
    expect(prisma.project.update).not.toHaveBeenCalled();
  });
});
