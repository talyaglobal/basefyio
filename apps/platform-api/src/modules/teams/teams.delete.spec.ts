import { TeamsService } from './teams.service';

/**
 * Deleting an organization: the trash is emptied with the full project teardown, a subscription at the payment
 * processor is ended, and only then do the rows go. Whatever cannot be removed keeps the organization.
 */
function setup(opts: { trashed?: number; onCompute?: number; remaining?: number; failed?: string[]; billingError?: Error } = {}) {
  const order: string[] = [];
  const count = (args: any) => (args?.where?.dbHost ? (opts.onCompute ?? 0) : args?.where?.status === 'DELETED' ? (opts.trashed ?? 0) : 0);
  const tx = {
    project: { count: jest.fn(async (args?: any) => (args?.where?.dbHost ? 0 : (opts.remaining ?? 0))), deleteMany: jest.fn() },
    user: { updateMany: jest.fn(async () => ({ count: 0 })) },
    team: { delete: jest.fn(async () => void order.push('team')) },
  };
  const prisma = {
    team: { findUnique: jest.fn(async () => ({ id: 't1', name: 'Team', personalForUserId: null })) },
    project: { count: jest.fn(async (args?: any) => count(args)) },
    $transaction: jest.fn(async (fn: any) => fn(tx)),
  };
  const projects = {
    purgeTrashOfTeam: jest.fn(async () => {
      order.push('trash');
      return { removed: 1, failed: opts.failed ?? [] };
    }),
  };
  const billing = {
    endProcessorSubscription: jest.fn(async () => {
      order.push('subscription');
      if (opts.billingError) throw opts.billingError;
    }),
  };
  const none = {} as any;
  const svc = new TeamsService(prisma as any, none, none, none, billing as any, none, none, { get: () => projects } as any);
  jest.spyOn(svc as any, 'assertOwner').mockResolvedValue(undefined);
  return { svc, prisma, tx, projects, billing, order };
}

describe('TeamsService.deleteTeam', () => {
  it('tears the trash down, ends the subscription, then removes the organization', async () => {
    const { svc, tx, projects, order } = setup({ trashed: 2 });
    await expect(svc.deleteTeam('t1', 'u1')).resolves.toMatchObject({ deleted: true });
    expect(projects.purgeTrashOfTeam).toHaveBeenCalledWith('t1', 'u1');
    expect(order).toEqual(['trash', 'subscription', 'team']);
    // Rows are never dropped without the teardown of what they point to.
    expect(tx.project.deleteMany).not.toHaveBeenCalled();
  });

  it('an empty trash needs no teardown', async () => {
    const { svc, projects, order } = setup();
    await svc.deleteTeam('t1', 'u1');
    expect(projects.purgeTrashOfTeam).not.toHaveBeenCalled();
    expect(order).toEqual(['subscription', 'team']);
  });

  it('a project that could not be removed keeps the organization and its subscription', async () => {
    const { svc, prisma, billing } = setup({ trashed: 2, failed: ['Shop'] });
    await expect(svc.deleteTeam('t1', 'u1')).rejects.toThrow('Could not empty the trash of this organization yet (Shop)');
    expect(billing.endProcessorSubscription).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('a subscription that could not be ended keeps the organization', async () => {
    const { svc, prisma } = setup({ billingError: new Error('processor down') });
    await expect(svc.deleteTeam('t1', 'u1')).rejects.toThrow('processor down');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('a project that appears meanwhile stops the delete', async () => {
    const { svc, tx } = setup({ remaining: 1 });
    await expect(svc.deleteTeam('t1', 'u1')).rejects.toThrow('Move or delete active projects first');
    expect(tx.team.delete).not.toHaveBeenCalled();
  });

  it('a trashed project on a reserved compute instance refuses the delete before anything is touched', async () => {
    const { svc, prisma, projects, billing } = setup({ trashed: 1, onCompute: 1 });
    await expect(svc.deleteTeam('t1', 'u1')).rejects.toThrow(
      'This team has a project in the trash whose database runs on a compute size reserved for it.',
    );
    expect(prisma.project.count).toHaveBeenCalledWith({
      where: { teamId: 't1', status: 'DELETED', dbHost: { startsWith: 'p-', endsWith: '.svc' } },
    });
    expect(projects.purgeTrashOfTeam).not.toHaveBeenCalled();
    expect(billing.endProcessorSubscription).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});
