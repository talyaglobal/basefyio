import { AuthService } from '../auth/auth.service';
import { ProjectsService } from '../projects/projects.service';
import { StripeService } from '../stripe/stripe.service';
import { BillingService } from './billing.service';

const quiet = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };

/** The real methods on a bare object: only what the path touches is provided. */
function billingWith(subscriptionId: string | null | undefined, end: jest.Mock) {
  const svc = Object.create(BillingService.prototype);
  Object.assign(svc, {
    logger: quiet,
    stripe: { endSubscriptionNow: end },
    prisma: {
      subscription: { findUnique: jest.fn(async () => (subscriptionId === undefined ? null : { stripeSubscriptionId: subscriptionId })) },
    },
  });
  return svc as BillingService;
}

describe('BillingService.endProcessorSubscription', () => {
  it('ends the subscription that would go on charging', async () => {
    const end = jest.fn(async () => undefined);
    await billingWith('sub_1', end).endProcessorSubscription('t1');
    expect(end).toHaveBeenCalledWith('sub_1');
  });

  it.each([['prepaid or Free', null], ['no subscription row', undefined]])('%s: the processor is not asked', async (_n, id) => {
    const end = jest.fn();
    await billingWith(id as any, end).endProcessorSubscription('t1');
    expect(end).not.toHaveBeenCalled();
  });

  it('no confirmation from the processor refuses the delete with a clear answer', async () => {
    const end = jest.fn(async () => {
      throw new Error('timeout');
    });
    await expect(billingWith('sub_1', end).endProcessorSubscription('t1')).rejects.toMatchObject({
      status: 503,
      message: expect.stringContaining('the organization was not deleted'),
    });
  });
});

describe('StripeService.endSubscriptionNow', () => {
  function stripeWith(retrieve: jest.Mock, cancel = jest.fn(async () => ({}))) {
    const svc = Object.create(StripeService.prototype);
    Object.assign(svc, { enabled: true, logger: quiet, stripe: { subscriptions: { retrieve, cancel } } });
    return { svc: svc as StripeService, cancel };
  }

  it('cancels a running subscription at once', async () => {
    const { svc, cancel } = stripeWith(jest.fn(async () => ({ status: 'active' })));
    await svc.endSubscriptionNow('sub_1');
    expect(cancel).toHaveBeenCalledWith('sub_1');
  });

  it('one that is already over is left alone', async () => {
    const { svc, cancel } = stripeWith(jest.fn(async () => ({ status: 'canceled' })));
    await svc.endSubscriptionNow('sub_1');
    expect(cancel).not.toHaveBeenCalled();
  });

  it('one the account does not know counts as ended; any other failure is reported', async () => {
    const missing = Object.assign(new Error('No such subscription'), { code: 'resource_missing' });
    await expect(stripeWith(jest.fn().mockRejectedValue(missing)).svc.endSubscriptionNow('sub_1')).resolves.toBeUndefined();
    await expect(stripeWith(jest.fn().mockRejectedValue(new Error('down'))).svc.endSubscriptionNow('sub_1')).rejects.toThrow('down');
  });
});

describe('Deleting an organization from the root console', () => {
  function authWith(end: jest.Mock) {
    const prisma = {
      team: { findUnique: jest.fn(async () => ({ id: 't1', name: 'Team', personalForUserId: null, _count: { projects: 0 } })), delete: jest.fn() },
      user: { updateMany: jest.fn() },
      $transaction: jest.fn(async () => []),
    };
    const svc = Object.create(AuthService.prototype);
    Object.assign(svc, { logger: quiet, prisma, billing: { endProcessorSubscription: end } });
    return { svc: svc as AuthService, prisma };
  }

  it('ends the subscription first', async () => {
    const end = jest.fn(async () => undefined);
    const { svc, prisma } = authWith(end);
    await expect(svc.deleteManagementTeamByRoot('t1')).resolves.toMatchObject({ deleted: true });
    expect(end.mock.invocationCallOrder[0]).toBeLessThan(prisma.$transaction.mock.invocationCallOrder[0]);
  });

  it('is refused when the subscription could not be ended', async () => {
    const { svc, prisma } = authWith(jest.fn().mockRejectedValue(new Error('refused')));
    await expect(svc.deleteManagementTeamByRoot('t1')).rejects.toThrow('refused');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});

describe('ProjectsService.purgeTrashOfTeam', () => {
  it('tears every trashed project down once and names the ones that failed', async () => {
    const rows = ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id, name: id.toUpperCase() }));
    const findMany = jest.fn(async () => [...rows]);
    const teardown = jest.fn(async (p: { id: string }) => {
      if (p.id === 'c') throw new Error('database busy');
    });
    const svc = Object.create(ProjectsService.prototype);
    Object.assign(svc, { logger: quiet, prisma: { project: { findMany } }, performPermanentTeardown: teardown });
    await expect(svc.purgeTrashOfTeam('t1', 'u1')).resolves.toEqual({ removed: 4, failed: ['C'] });
    expect(findMany).toHaveBeenCalledWith({ where: { teamId: 't1', status: 'DELETED' } });
    expect(teardown.mock.calls.map(([p]) => p.id).sort()).toEqual(['a', 'b', 'c', 'd', 'e']);
  });
});
