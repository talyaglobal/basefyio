import { QuotaService } from './quota.service';

describe('QuotaService: a team without a subscription', () => {
  it('two first requests at once share one free subscription', async () => {
    const free = { id: 'plan-free', name: 'free', displayName: 'Free', maxProjects: 2 };
    let row: any = null;
    const create = jest.fn();
    const prisma = {
      plan: { findUnique: async () => free },
      subscription: {
        findUnique: async () => row,
        findUniqueOrThrow: async () => row,
        create,
        upsert: jest.fn(async ({ create: data }: any) => (row ??= { ...data, plan: free })),
      },
      teamUsage: { upsert: async () => ({}) },
      project: { count: async () => 0 },
    };
    const quota = new QuotaService(prisma as any, { getTeamUsage: async () => null } as any);
    await expect(Promise.all([quota.assertCanCreateProject('t1'), quota.assertCanCreateProject('t1')])).resolves.toHaveLength(2);
    expect(prisma.subscription.upsert).toHaveBeenCalledTimes(2);
    expect(create).not.toHaveBeenCalled();
    expect(row).toMatchObject({ teamId: 't1', planId: 'plan-free', status: 'ACTIVE' });
  });
});
