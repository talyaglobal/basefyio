import { BillingService } from './billing.service';

/** `subscription` with the unique team id of the real table. */
function setup(existing: any = null) {
  let row = existing;
  const prisma: any = {
    plan: { findUnique: async () => ({ id: 'plan-free', name: 'free' }) },
    team: { findUnique: async () => ({ name: 'Acme' }) },
    subscription: {
      findUnique: async () => row,
      findUniqueOrThrow: async () => row,
      upsert: jest.fn(async ({ create }: any) => (row ??= { id: 's1', ...create })),
      updateMany: jest.fn(async ({ data }: any) => {
        if (row.stripeCustomerId) return { count: 0 };
        row = { ...row, ...data };
        return { count: 1 };
      }),
    },
    teamUsage: { upsert: jest.fn(async () => ({})) },
  };
  const svc: any = Object.create(BillingService.prototype);
  svc.prisma = prisma;
  svc.stripe = { isEnabled: () => true, getOrCreateCustomer: jest.fn(async () => ({ id: 'cus_1' })), getDefaultPaymentMethod: async () => null };
  svc.logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
  svc.getScheduledPlanChange = async () => null;
  return { svc, prisma, row: () => row };
}

describe('BillingService: the free subscription of a new team', () => {
  it('is created with its Stripe customer', async () => {
    const t = setup();
    await t.svc.createFreeSubscription('t1', 'owner@example.com');
    expect(t.row()).toMatchObject({ teamId: 't1', planId: 'plan-free', status: 'ACTIVE', stripeCustomerId: 'cus_1' });
  });

  it('two first requests at once both get the subscription', async () => {
    const t = setup();
    const [a, b] = await Promise.all([t.svc.getTeamSubscription('t1'), t.svc.getTeamSubscription('t1')]);
    expect(a.id).toBe('s1');
    expect(b.id).toBe('s1');
    expect(t.svc.logger.error).not.toHaveBeenCalled();
  });

  it('a subscription made meanwhile keeps its plan and gets the missing Stripe customer', async () => {
    const t = setup({ id: 's0', teamId: 't1', planId: 'plan-pro', status: 'ACTIVE', stripeCustomerId: null });
    await expect(t.svc.createFreeSubscription('t1', 'owner@example.com')).resolves.toMatchObject({ id: 's0', planId: 'plan-pro', stripeCustomerId: 'cus_1' });
  });

  it('never replaces a Stripe customer that is there', async () => {
    const t = setup({ id: 's0', teamId: 't1', planId: 'plan-pro', status: 'ACTIVE', stripeCustomerId: 'cus_0' });
    await t.svc.createFreeSubscription('t1', 'owner@example.com');
    expect(t.row().stripeCustomerId).toBe('cus_0');
    expect(t.prisma.subscription.updateMany).not.toHaveBeenCalled();
  });
});
