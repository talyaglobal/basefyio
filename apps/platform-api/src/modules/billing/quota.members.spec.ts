import { QuotaService } from './quota.service';

function quotaWith(maxTeamMembers: number | null, members: number, cachedCount: number) {
  const plan = { displayName: 'Free', maxTeamMembers };
  const prisma = {
    subscription: { findUnique: async () => ({ plan }) },
    teamMember: { count: jest.fn(async () => members) },
  };
  return { prisma, quota: new QuotaService(prisma as any, { getTeamUsage: async () => ({ memberCount: cachedCount }) } as any) };
}

describe('QuotaService: team members', () => {
  it('counts the memberships, not the cached figure', async () => {
    // A member deleted their account; the cached figure still says 3.
    const { quota, prisma } = quotaWith(3, 2, 3);
    await expect(quota.assertCanInviteMember('t1')).resolves.toBeUndefined();
    await expect(quota.assertCanJoinTeam('t1')).resolves.toBeUndefined();
    expect(prisma.teamMember.count).toHaveBeenCalledWith({ where: { teamId: 't1' } });
  });

  it('refuses an invite and an acceptance when every seat is taken', async () => {
    const { quota } = quotaWith(3, 3, 1);
    await expect(quota.assertCanInviteMember('t1')).rejects.toMatchObject({ status: 402, resource: 'team_members' });
    await expect(quota.assertCanJoinTeam('t1')).rejects.toMatchObject({ status: 402, resource: 'team_members' });
    const refusal = await quota.assertCanInviteMember('t1').catch((e) => e.getResponse());
    expect(refusal).toMatchObject({ code: expect.stringMatching(/^[A-Z_]+$/), message: expect.stringContaining('3'), details: expect.objectContaining({ plan: 'Free' }) });
  });

  it('counts nothing on a plan without a member limit', async () => {
    const { quota, prisma } = quotaWith(null, 50, 50);
    await expect(quota.assertCanJoinTeam('t1')).resolves.toBeUndefined();
    expect(prisma.teamMember.count).not.toHaveBeenCalled();
  });
});
