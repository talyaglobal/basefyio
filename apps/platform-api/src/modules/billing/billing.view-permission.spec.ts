import { ForbiddenException, Logger } from '@nestjs/common';
import { BillingService, redactSubscriptionForRole } from './billing.service';
import { BillingController } from './billing.controller';

/**
 * QA #633: a MEMBER whose role lacks canViewBilling read the subscription (with the payment
 * processor ids) and opened the billing page. Every billing read checks canViewBilling, as far as
 * ORG_PERMISSIONS_ENFORCED reaches, and the processor ids stay with owners and admins.
 */
function makeService(role: 'OWNER' | 'ADMIN' | 'MEMBER', canViewBilling: boolean) {
  const prisma = {
    teamMember: { findUnique: jest.fn().mockResolvedValue({ role }) },
    teamRolePermission: { findUnique: jest.fn().mockResolvedValue({ canViewBilling, canManageBilling: false }) },
    invoice: { findFirst: jest.fn().mockResolvedValue(null), findMany: jest.fn().mockResolvedValue([]) },
    subscription: { findUnique: jest.fn().mockResolvedValue(null) },
  };
  const service = new BillingService(prisma as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any) as any;
  (service as any).logger = new Logger('test');
  jest.spyOn((service as any).logger, 'warn').mockImplementation(() => undefined);
  jest.spyOn(service, 'getTeamSubscription').mockResolvedValue({
    id: 's1',
    status: 'ACTIVE',
    stripeCustomerId: 'cus_123',
    stripeSubscriptionId: 'sub_123',
    plan: { name: 'pro' },
    team: { id: 't', githubOAuthToken: 'secret', accountStatus: 'ACTIVE' },
    accountStatus: 'ACTIVE',
  });
  return { service, prisma };
}

describe('billing reads and canViewBilling (#633)', () => {
  const prev = process.env.ORG_PERMISSIONS_ENFORCED;
  afterEach(() => {
    if (prev === undefined) delete process.env.ORG_PERMISSIONS_ENFORCED;
    else process.env.ORG_PERMISSIONS_ENFORCED = prev;
  });

  describe('enforce', () => {
    beforeEach(() => { process.env.ORG_PERMISSIONS_ENFORCED = 'enforce'; });

    it.each([
      ['subscription', (s: any) => s.getTeamSubscriptionForUser('t', 'u')],
      ['invoices', (s: any) => s.getInvoices('t', 'u')],
      ['invoice pdf', (s: any) => s.generateInvoicePdf('t', 'u', 'inv')],
      ['payment method', (s: any) => s.getPaymentMethod('t', 'u')],
      ['payment methods', (s: any) => s.listPaymentMethods('t', 'u')],
      ['usage / costs / account gate', (s: any) => s.verifyCanViewBilling('t', 'u')],
    ])('%s is 403 for a MEMBER without canViewBilling', async (_name, call) => {
      const { service } = makeService('MEMBER', false);
      await expect(call(service)).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('lets a MEMBER whose role was granted canViewBilling read, without the processor ids', async () => {
      const { service } = makeService('MEMBER', true);
      const sub = await service.getTeamSubscriptionForUser('t', 'u');
      expect(sub.stripeCustomerId).toBe('redacted');
      expect(sub.stripeSubscriptionId).toBe('redacted');
      expect(sub.team).toBeUndefined();
      expect(JSON.stringify(sub)).not.toContain('cus_123');
      expect(JSON.stringify(sub)).not.toContain('secret');
    });
  });

  it('log mode (the default) still answers, but never with the processor ids or the team row', async () => {
    delete process.env.ORG_PERMISSIONS_ENFORCED;
    const { service } = makeService('MEMBER', false);
    const sub = await service.getTeamSubscriptionForUser('t', 'u');
    expect(sub.plan).toEqual({ name: 'pro' });
    expect(JSON.stringify(sub)).not.toContain('cus_123');
    expect(JSON.stringify(sub)).not.toContain('sub_123');
    expect(sub.team).toBeUndefined();
  });

  it('the owner keeps the processor ids but never the team row', async () => {
    const { service } = makeService('OWNER', false);
    const sub = await service.getTeamSubscriptionForUser('t', 'u');
    expect(sub.stripeCustomerId).toBe('cus_123');
    expect(sub.team).toBeUndefined();
  });

  it('redactSubscriptionForRole keeps ids for ADMIN and nulls absent ids for MEMBER', () => {
    expect(redactSubscriptionForRole({ stripeCustomerId: 'c', team: {} }, 'ADMIN')).toEqual({ stripeCustomerId: 'c' });
    expect(redactSubscriptionForRole({ stripeCustomerId: null, stripeSubscriptionId: null }, 'MEMBER')).toEqual({
      stripeCustomerId: null,
      stripeSubscriptionId: null,
    });
  });

  it('GET /billing/account checks canViewBilling, not just membership', async () => {
    const billing = {
      verifyCanViewBilling: jest.fn().mockRejectedValue(new ForbiddenException('no')),
      verifyTeamMembership: jest.fn().mockResolvedValue(undefined),
      getBillingAccount: jest.fn(),
    };
    const ctrl = Object.create(BillingController.prototype) as any;
    ctrl.billing = billing;
    await expect(ctrl.getBillingAccount({ user: { sub: 'u' } }, 't')).rejects.toBeInstanceOf(ForbiddenException);
    expect(billing.getBillingAccount).not.toHaveBeenCalled();
  });
});
