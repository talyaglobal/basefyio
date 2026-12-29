import { ForbiddenException } from '@nestjs/common';
import { ProjectsService } from './projects.service';
import { ProjectExportService } from './project-export.service';
import { projectAdminMode } from '../teams/role-permissions';

/**
 * QA #634 / #635: a MEMBER who did not create the project could change its description
 * (PATCH /projects/:id) and export the whole project (POST /projects/:id/export), while deleting
 * a backup needed the project's administrators. Behind PROJECT_ADMIN_ACTIONS_ENFORCED, off by default.
 */

const ROW = { id: 'p1', teamId: 't1', name: 'Shop', slug: 'shop', description: 'old', folderId: null, storagePrefix: null, createdBy: 'creator' };

function memberPerms(canDeleteProjects = false) {
  return { findUnique: jest.fn(async () => ({ canDeleteProjects })) };
}

function buildProjects(role: string, opts: { canDeleteProjects?: boolean } = {}) {
  const svc: any = Object.create(ProjectsService.prototype);
  svc.logger = { warn: jest.fn(), log: jest.fn() };
  const updated = { ...ROW, description: 'new' };
  svc.prisma = {
    project: {
      findFirst: jest.fn().mockResolvedValueOnce(ROW).mockResolvedValue(null),
      findUnique: jest.fn(async () => updated),
      update: jest.fn(async () => updated),
    },
    projectTagAssignment: { findMany: jest.fn(async () => []), deleteMany: jest.fn(), createMany: jest.fn() },
    projectTag: { count: jest.fn(async () => 0) },
    projectFolder: { findFirst: jest.fn(async () => ({ id: 'f2' })) },
    teamRolePermission: memberPerms(opts.canDeleteProjects),
    $transaction: jest.fn(async (fn: any) => fn(svc.prisma)),
  };
  svc.assertTeamMember = jest.fn(async () => role);
  svc.activity = { append: jest.fn() };
  svc.teamMemberUserIds = jest.fn(async () => []);
  svc.resolveActorName = jest.fn(async () => 'Ada');
  svc.realtime = { publish: jest.fn() };
  svc.uniqueSlug = jest.fn(async () => 'new');
  svc.toSlug = (s: string) => s.toLowerCase();
  return svc as any;
}

function buildExport(role: string, createdBy = 'creator') {
  const prisma = {
    project: { findUnique: jest.fn(async () => ({ id: 'p1', slug: 'shop', status: 'ACTIVE' })) },
    teamMember: { findUnique: jest.fn(async () => ({ role })) },
    teamRolePermission: memberPerms(false),
  };
  const projects = { findOne: jest.fn(async () => ({ id: 'p1', teamId: 't1', createdBy })) };
  const queue = {
    isPaused: jest.fn(async () => false),
    resume: jest.fn(),
    add: jest.fn(async () => ({ id: 'job1' })),
  };
  const svc = new ProjectExportService(prisma as any, {} as any, projects as any, {} as any, queue as any, { append: jest.fn() } as any);
  return { svc, queue };
}

describe('project administrator actions (#634, #635)', () => {
  const prev = process.env.PROJECT_ADMIN_ACTIONS_ENFORCED;
  afterEach(() => {
    if (prev === undefined) delete process.env.PROJECT_ADMIN_ACTIONS_ENFORCED;
    else process.env.PROJECT_ADMIN_ACTIONS_ENFORCED = prev;
  });

  it('is off by default and for unknown values', () => {
    delete process.env.PROJECT_ADMIN_ACTIONS_ENFORCED;
    expect(projectAdminMode()).toBe('off');
    process.env.PROJECT_ADMIN_ACTIONS_ENFORCED = 'yes';
    expect(projectAdminMode()).toBe('off');
  });

  describe('PATCH /projects/:id', () => {
    it('off: a MEMBER may still change the description (unchanged behaviour)', async () => {
      delete process.env.PROJECT_ADMIN_ACTIONS_ENFORCED;
      const svc = buildProjects('MEMBER');
      await svc.update('p1', 'someone', { description: 'new' });
      expect(svc.prisma.project.update).toHaveBeenCalled();
    });

    it('log: allowed, and the would-be denial is logged', async () => {
      process.env.PROJECT_ADMIN_ACTIONS_ENFORCED = 'log';
      const svc = buildProjects('MEMBER');
      await svc.update('p1', 'someone', { description: 'new' });
      expect(svc.prisma.project.update).toHaveBeenCalled();
      expect(svc.logger.warn).toHaveBeenCalledWith(expect.stringContaining('PROJECT_ADMIN_ACTIONS_ENFORCED=log'));
    });

    it('enforce: 403 for a MEMBER who did not create the project', async () => {
      process.env.PROJECT_ADMIN_ACTIONS_ENFORCED = 'enforce';
      const svc = buildProjects('MEMBER');
      await expect(svc.update('p1', 'someone', { description: 'new' })).rejects.toBeInstanceOf(ForbiddenException);
      await expect(buildProjects('MEMBER').update('p1', 'someone', { name: 'Other' })).rejects.toBeInstanceOf(ForbiddenException);
      expect(svc.prisma.project.update).not.toHaveBeenCalled();
    });

    it('enforce: the creator, an ADMIN, the OWNER and a role granted canDeleteProjects may', async () => {
      process.env.PROJECT_ADMIN_ACTIONS_ENFORCED = 'enforce';
      for (const [role, user, grant] of [
        ['MEMBER', 'creator', false],
        ['ADMIN', 'someone', false],
        ['OWNER', 'someone', false],
        ['MEMBER', 'someone', true],
      ] as const) {
        const svc = buildProjects(role, { canDeleteProjects: grant });
        await svc.update('p1', user, { description: 'new' });
        expect(svc.prisma.project.update).toHaveBeenCalled();
      }
    });

    it('enforce: filing in a folder stays open to every member', async () => {
      process.env.PROJECT_ADMIN_ACTIONS_ENFORCED = 'enforce';
      const svc = buildProjects('MEMBER');
      await svc.update('p1', 'someone', { folderId: 'f2' });
      expect(svc.prisma.project.update).toHaveBeenCalled();
    });
  });

  describe('POST /projects/:id/export', () => {
    it('enforce: 403 for a MEMBER who did not create the project; nothing is queued', async () => {
      process.env.PROJECT_ADMIN_ACTIONS_ENFORCED = 'enforce';
      const { svc, queue } = buildExport('MEMBER');
      await expect(svc.startExport('p1', 'someone')).rejects.toBeInstanceOf(ForbiddenException);
      expect(queue.add).not.toHaveBeenCalled();
    });

    it('enforce: the creator and an ADMIN may export', async () => {
      process.env.PROJECT_ADMIN_ACTIONS_ENFORCED = 'enforce';
      const a = buildExport('MEMBER');
      await expect(a.svc.startExport('p1', 'creator')).resolves.toBeDefined();
      const b = buildExport('ADMIN');
      await expect(b.svc.startExport('p1', 'someone')).resolves.toBeDefined();
    });

    it('off (default): a MEMBER may still export', async () => {
      delete process.env.PROJECT_ADMIN_ACTIONS_ENFORCED;
      const { svc, queue } = buildExport('MEMBER');
      await svc.startExport('p1', 'someone');
      expect(queue.add).toHaveBeenCalled();
    });
  });

  describe('GET /projects/:id says who may rename, describe and export', () => {
    async function canAdminister(role: string, userId: string) {
      const svc = buildProjects(role);
      svc.prisma.project.findFirst = jest.fn(async () => ({ ...ROW, status: 'ACTIVE' }));
      svc.prisma.projectActivityLog = { findFirst: jest.fn(async () => null) };
      svc.prisma.projectRepoMigration = { findFirst: jest.fn(async () => null) };
      svc.config = { get: () => undefined };
      return (await svc.findOne('p1', userId)).canAdminister;
    }

    it('follows the switch: everyone while off, project administrators while enforced', async () => {
      delete process.env.PROJECT_ADMIN_ACTIONS_ENFORCED;
      expect(await canAdminister('MEMBER', 'someone')).toBe(true);
      process.env.PROJECT_ADMIN_ACTIONS_ENFORCED = 'enforce';
      expect(await canAdminister('MEMBER', 'someone')).toBe(false);
      expect(await canAdminister('MEMBER', 'creator')).toBe(true);
      expect(await canAdminister('ADMIN', 'someone')).toBe(true);
    });
  });
});
