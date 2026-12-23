import { ForbiddenException } from '@nestjs/common';
import { BillingService } from '../billing/billing.service';
import { ProvisioningService } from '../provisioning/provisioning.service';
import { ProjectsService } from './projects.service';

/**
 * The private assertTeamMember copies: a missing or non-string teamId (`?teamId[not]=x` arrives as
 * an object) is refused before Prisma sees it, and a plain id still checks the exact pair.
 */
describe.each([
  ['BillingService', BillingService],
  ['ProvisioningService', ProvisioningService],
  ['ProjectsService', ProjectsService],
] as const)('%s.assertTeamMember', (_name, Svc) => {
  function make(member: unknown = { role: 'OWNER' }) {
    const svc: any = Object.create((Svc as any).prototype);
    svc.prisma = { teamMember: { findUnique: jest.fn(async () => member) } };
    return svc;
  }

  it.each([undefined, '', null, { not: 'zzz' }, ['t1']])('refuses teamId %j without a query', async (teamId) => {
    const svc = make();
    await expect(svc.assertTeamMember(teamId, 'u1')).rejects.toBeInstanceOf(ForbiddenException);
    expect(svc.prisma.teamMember.findUnique).not.toHaveBeenCalled();
  });

  it('checks the exact team and user pair', async () => {
    const svc = make();
    await svc.assertTeamMember('t1', 'u1');
    expect(svc.prisma.teamMember.findUnique).toHaveBeenCalledWith({ where: { teamId_userId: { teamId: 't1', userId: 'u1' } } });
  });

  it('refuses a user who is not in the team', async () => {
    const svc = make(null);
    await expect(svc.assertTeamMember('t1', 'u1')).rejects.toBeInstanceOf(ForbiddenException);
  });
});
