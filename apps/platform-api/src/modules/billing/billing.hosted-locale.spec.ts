import { Logger } from '@nestjs/common';
import { OrganizationsService } from '../organizations/organizations.service';
import { BillingService } from './billing.service';

/** The language of the hosted Checkout and Billing Portal pages. In-memory fakes only. */

const PRO = { id: 'pl-pro', name: 'pro', displayName: 'Pro', priceMonthly: 2000, isPublic: true, features: null, stripePriceId: 'price_pro' };
const CHECKOUT = { customerId: 'cus_1', priceId: 'price_pro', teamId: 't1', successUrl: 's', cancelUrl: 'c' };
const PORTAL = { customerId: 'cus_1', returnUrl: 'r' };

function setup(locale?: string | null) {
  const prisma: any = {
    plan: { findUnique: jest.fn(async () => PRO) },
    team: { findUnique: jest.fn(async () => ({ id: 't1', name: 'Acme' })) },
    user: { findUnique: jest.fn(async () => ({ id: 'u1', email: 'owner@acme.test', locale })) },
  };
  const processor: any = {
    isEnabled: () => true,
    getOrCreateCustomer: jest.fn(async () => ({ id: 'cus_1' })),
    getDefaultPaymentMethod: jest.fn(async () => ({ id: 'pm_1' })),
    createCheckoutSession: jest.fn(async () => ({ id: 'cs_1', url: 'https://checkout' })),
    createPortalSession: jest.fn(async () => ({ id: 'bps_1', url: 'https://portal' })),
  };
  const none = {} as any;
  const service = new BillingService(prisma, processor, none, none, none, none, none);
  jest.spyOn(service as any, 'assertTeamOwner').mockResolvedValue(undefined);
  jest.spyOn(service, 'getTeamSubscription').mockResolvedValue({
    id: 'sub-1', stripeCustomerId: 'cus_1', stripeSubscriptionId: null, status: 'ACTIVE', plan: { name: 'free', priceMonthly: 0 },
  } as any);
  return { service, prisma, processor };
}

const saved = process.env.I18N_APP_LOCALES;
let warn: jest.SpyInstance;

beforeEach(() => {
  delete process.env.I18N_APP_LOCALES;
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  if (saved === undefined) delete process.env.I18N_APP_LOCALES;
  else process.env.I18N_APP_LOCALES = saved;
});

describe('only English switched on', () => {
  it.each([undefined, '', 'en'])('I18N_APP_LOCALES=%p: no locale and no extra query', async (list) => {
    if (list !== undefined) process.env.I18N_APP_LOCALES = list;
    const { service, prisma, processor } = setup('tr');

    await service.createPortalSession('t1', 'u1', 'r');
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
    expect(processor.createPortalSession.mock.calls).toStrictEqual([[PORTAL]]);

    await service.createCheckoutSession('t1', 'u1', 'pro', 's', 'c');
    // The one read checkout has always made, for the customer's e-mail address.
    expect(prisma.user.findUnique.mock.calls).toStrictEqual([[{ where: { id: 'u1' } }]]);
    expect(processor.createCheckoutSession.mock.calls).toStrictEqual([[CHECKOUT]]);
  });
});

describe('several languages switched on', () => {
  beforeEach(() => {
    process.env.I18N_APP_LOCALES = 'en,tr,pt-BR,zh-Hans,hi,ar';
  });

  it.each([
    ['tr', 'tr'],
    ['pt-BR', 'pt-BR'],
    ['zh-Hans', 'zh'],
    ['hi', 'en'],
    ['ar', 'en'],
    ['en', 'en'],
  ])('a saved %s opens both pages in %s', async (locale, expected) => {
    const { service, prisma, processor } = setup(locale);
    await service.createCheckoutSession('t1', 'u1', 'pro', 's', 'c');
    expect(prisma.user.findUnique).toHaveBeenCalledTimes(1);
    await service.createPortalSession('t1', 'u1', 'r');
    expect(processor.createCheckoutSession.mock.calls).toStrictEqual([[{ ...CHECKOUT, locale: expected }]]);
    expect(processor.createPortalSession.mock.calls).toStrictEqual([[{ ...PORTAL, locale: expected }]]);
  });

  it.each([null, undefined, '', 'xx', 'en-XA', 'de'])('a saved %p leaves the language to Stripe', async (locale) => {
    const { service, processor } = setup(locale);
    await service.createCheckoutSession('t1', 'u1', 'pro', 's', 'c');
    await service.createPortalSession('t1', 'u1', 'r');
    expect(processor.createCheckoutSession.mock.calls).toStrictEqual([[CHECKOUT]]);
    expect(processor.createPortalSession.mock.calls).toStrictEqual([[PORTAL]]);
  });

  it('opens the portal without a language when the lookup fails, with one warning that names nobody', async () => {
    const { service, prisma, processor } = setup('tr');
    prisma.user.findUnique.mockRejectedValue(new Error('lost connection for u1 owner@acme.test'));
    await expect(service.createPortalSession('t1', 'u1', 'r')).resolves.toEqual({ url: 'https://portal' });
    expect(processor.createPortalSession.mock.calls).toStrictEqual([[PORTAL]]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0].join(' ')).not.toMatch(/u1|acme/);
  });

  it('opens the portal without a language when the lookup hangs', async () => {
    jest.useFakeTimers();
    const { service, prisma, processor } = setup('tr');
    prisma.user.findUnique.mockReturnValue(new Promise(() => undefined));
    const opened = service.createPortalSession('t1', 'u1', 'r');
    await jest.advanceTimersByTimeAsync(1000);
    await expect(opened).resolves.toEqual({ url: 'https://portal' });
    expect(processor.createPortalSession.mock.calls).toStrictEqual([[PORTAL]]);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('a new organization on a paid plan checks out in the same language', async () => {
    const { service, prisma, processor } = setup('tr');
    const teams: any = { create: jest.fn(async () => ({ id: 't1', name: 'Acme', kind: 'COMPANY', createdAt: new Date() })) };
    const organizations = new OrganizationsService(prisma, teams, service, {} as any);
    const result = await organizations.create('u1', { name: 'Acme', planName: 'pro', successUrl: 's', cancelUrl: 'c' });
    expect(result.checkoutUrl).toBe('https://checkout');
    expect(processor.createCheckoutSession.mock.calls).toStrictEqual([[{ ...CHECKOUT, locale: 'tr' }]]);
  });
});
