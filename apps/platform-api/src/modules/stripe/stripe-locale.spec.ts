import { LOCALES, PSEUDO_LOCALE } from '@basefyio/i18n';
import { Logger } from '@nestjs/common';
import { hostedPageLocale, isHostedPageLocale } from './stripe-locale';
import { StripeService } from './stripe.service';

const ALL = { I18N_APP_LOCALES: LOCALES.map((l) => l.code).join(',') } as NodeJS.ProcessEnv;

describe('hosted page languages', () => {
  it.each([...LOCALES, PSEUDO_LOCALE].map((l) => [l.code, l.stripeCheckout]))(
    'the registry code of %s (%s) is one the SDK accepts',
    (_code, stripeCheckout) => expect(isHostedPageLocale(stripeCheckout)).toBe(true),
  );

  it.each([undefined, null, '', 'auto', 'hi', 'ar', 'zh-Hans', 'en-XA', 'TR', 'toString'])('refuses %p', (code) => {
    expect(isHostedPageLocale(code)).toBe(false);
  });

  it('gives nothing while only English is on', () => {
    for (const env of [{}, { I18N_APP_LOCALES: '' }, { I18N_APP_LOCALES: 'en' }, { I18N_APP_LOCALES: 'en,en-XA' }]) {
      expect(hostedPageLocale('tr', env as NodeJS.ProcessEnv)).toBeUndefined();
      expect(hostedPageLocale('en', env as NodeJS.ProcessEnv)).toBeUndefined();
    }
  });

  it('gives every language of the registry its Checkout code', () => {
    for (const l of LOCALES) expect(hostedPageLocale(l.code, ALL)).toBe(l.stripeCheckout);
  });
});

describe('StripeService session requests', () => {
  const checkout = { customerId: 'cus_1', priceId: 'price_1', teamId: 't1', successUrl: 'https://a/ok', cancelUrl: 'https://a/no' };
  const portal = { customerId: 'cus_1', returnUrl: 'https://a/back' };
  // The whole requests as they were before languages: a stray key, even an undefined one, fails toStrictEqual.
  const checkoutRequest = {
    customer: 'cus_1',
    mode: 'subscription',
    payment_method_collection: 'always',
    line_items: [{ price: 'price_1', quantity: 1 }],
    success_url: 'https://a/ok',
    cancel_url: 'https://a/no',
    metadata: { teamId: 't1' },
    subscription_data: { metadata: { teamId: 't1' } },
  };
  const portalRequest = { customer: 'cus_1', return_url: 'https://a/back' };

  function setup() {
    const createCheckout = jest.fn(async (_params: unknown) => ({ id: 'cs_1', url: 'https://checkout' }));
    const createPortal = jest.fn(async (_params: unknown) => ({ id: 'bps_1', url: 'https://portal' }));
    const service = new StripeService({ get: () => undefined } as any);
    Object.assign(service, {
      enabled: true,
      stripe: { checkout: { sessions: { create: createCheckout } }, billingPortal: { sessions: { create: createPortal } } },
    });
    return { service, createCheckout, createPortal };
  }

  beforeEach(() => jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined));
  afterEach(() => jest.restoreAllMocks());

  it.each([
    ['no locale', {}],
    ['an undefined locale', { locale: undefined }],
    ['a code Stripe does not know', { locale: 'zh-Hans' }],
  ])('sends exactly the request without a language for %s', async (_label, extra) => {
    const { service, createCheckout, createPortal } = setup();
    await service.createCheckoutSession({ ...checkout, ...extra });
    await service.createPortalSession({ ...portal, ...extra });
    expect(createCheckout.mock.calls).toStrictEqual([[checkoutRequest]]);
    expect(JSON.stringify(createCheckout.mock.calls[0][0])).toBe(JSON.stringify(checkoutRequest));
    expect(createPortal.mock.calls).toStrictEqual([[portalRequest]]);
    expect(JSON.stringify(createPortal.mock.calls[0][0])).toBe(JSON.stringify(portalRequest));
  });

  it('adds the locale and nothing else', async () => {
    const { service, createCheckout, createPortal } = setup();
    await service.createCheckoutSession({ ...checkout, locale: 'pt-BR' });
    await service.createPortalSession({ ...portal, locale: 'pt-BR' });
    expect(createCheckout.mock.calls).toStrictEqual([[{ ...checkoutRequest, locale: 'pt-BR' }]]);
    expect(createPortal.mock.calls).toStrictEqual([[{ ...portalRequest, locale: 'pt-BR' }]]);
  });
});
