import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { ProjectsService } from './projects.service';

/** #627: a row-per-page size above the plan limit is refused, not accepted and silently ignored. */

const ROW = { id: 'p1', teamId: 't1', name: 'Shop', slug: 'shop', description: null, folderId: null, storagePrefix: null };

function build(planName: string) {
  const svc: any = Object.create(ProjectsService.prototype);
  svc.logger = { warn: jest.fn(), log: jest.fn() };
  svc.prisma = {
    project: {
      findFirst: jest.fn(async () => ROW),
      update: jest.fn(async () => ROW),
      findUnique: jest.fn(async () => ROW),
    },
    subscription: { findUnique: jest.fn(async () => ({ plan: { name: planName, features: {} } })) },
    $transaction: jest.fn(async (fn: any) => fn(svc.prisma)),
  };
  svc.assertTeamMember = jest.fn(async () => undefined);
  svc.activity = { append: jest.fn() };
  return { svc: svc as ProjectsService, prisma: svc.prisma };
}

describe('ProjectsService.update, maxRowsPerTable', () => {
  it.each([10000, 100000])('refuses %i on the Free plan with 403 and names the limit', async (n) => {
    const { svc, prisma } = build('Free');
    const err: any = await svc.update('p1', 'u1', { maxRowsPerTable: n }).catch((e) => e);
    expect(err).toBeInstanceOf(ForbiddenException);
    expect(err.message).toContain('Free plan limit of 1,000 rows per page');
    expect(prisma.project.update).not.toHaveBeenCalled();
  });

  it('refuses a size that is not offered', async () => {
    const { svc } = build('Pro');
    await expect(svc.update('p1', 'u1', { maxRowsPerTable: 5000 })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('saves a size within the plan limit', async () => {
    const { svc, prisma } = build('Pro');
    await svc.update('p1', 'u1', { maxRowsPerTable: 10000 });
    expect(prisma.project.update).toHaveBeenCalledWith({ where: { id: 'p1' }, data: { maxRowsPerTable: 10000 } });
  });
});
