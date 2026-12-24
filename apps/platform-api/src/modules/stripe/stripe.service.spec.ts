import Stripe from 'stripe';
import { StripeService } from './stripe.service';

const WEBHOOK_SECRET = ['whsec', 'made', 'up', 'for', 'tests'].join('_');

/** The service with a stand-in client; the webhook check uses the real library. Nothing here reaches Stripe. */
function service(client: Record<string, any> = {}, config: Record<string, string | undefined> = {}) {
  const s = new StripeService({ get: (k: string) => ({ 'stripe.webhookSecret': WEBHOOK_SECRET, ...config })[k] } as any);
  Object.assign(s as any, { stripe: { webhooks: Stripe.webhooks, ...client }, enabled: true, logger: { log: jest.fn(), warn: jest.fn() } });
  return s;
}
const team = { teamId: 't1', teamName: 'Acme', email: 'a@example.com' };

describe('getOrCreateCustomer', () => {
  const customers = (retrieve: jest.Mock) => ({ retrieve, create: jest.fn(async (d) => ({ id: 'cus_new', ...d })) });

  it('returns the customer it already has', async () => {
    const c = customers(jest.fn(async () => ({ id: 'cus_1' })));
    await expect(service({ customers: c }).getOrCreateCustomer({ ...team, existingCustomerId: 'cus_1' })).resolves.toMatchObject({ id: 'cus_1' });
    expect(c.create).not.toHaveBeenCalled();
  });

  it.each([
    ['an id this account does not know', jest.fn(async () => { throw Object.assign(new Error('No such customer'), { code: 'resource_missing' }); })],
    ['a deleted customer', jest.fn(async () => ({ id: 'cus_1', deleted: true }))],
  ])('makes a new customer for %s', async (_n, retrieve) => {
    const c = customers(retrieve);
    await expect(service({ customers: c }).getOrCreateCustomer({ ...team, existingCustomerId: 'cus_1' })).resolves.toMatchObject({ id: 'cus_new' });
    expect(c.create).toHaveBeenCalledWith({ name: 'Acme', email: 'a@example.com', metadata: { teamId: 't1' } });
  });

  it.each([{ code: 'api_error' }, { code: 'rate_limit' }, { type: 'StripeConnectionError' }])('makes no second customer when Stripe has trouble: %j', async (e) => {
    const c = customers(jest.fn(async () => { throw Object.assign(new Error('try later'), e); }));
    await expect(service({ customers: c }).getOrCreateCustomer({ ...team, existingCustomerId: 'cus_1' })).rejects.toThrow('try later');
    expect(c.create).not.toHaveBeenCalled();
  });
});

describe('webhook signature', () => {
  const body = JSON.stringify({ id: 'evt_1', object: 'event', type: 'invoice.paid', data: { object: {} } });
  const sign = (payload: string, over: { secret?: string; timestamp?: number } = {}) =>
    Stripe.webhooks.generateTestHeaderString({ payload, secret: WEBHOOK_SECRET, ...over } as any);

  it('accepts what Stripe signed', () => {
    expect(service().constructWebhookEvent(Buffer.from(body), sign(body))).toMatchObject({ id: 'evt_1', type: 'invoice.paid' });
  });

  it.each([
    ['a changed body', () => [body.replace('evt_1', 'evt_2'), sign(body)]],
    ['another secret', () => [body, sign(body, { secret: `${WEBHOOK_SECRET}x` })]],
    ['a signature from ten minutes ago', () => [body, sign(body, { timestamp: Math.floor(Date.now() / 1000) - 600 })]],
    ['no signature', () => [body, '']],
  ])('refuses %s', (_n, make) => {
    const [payload, header] = make();
    expect(() => service().constructWebhookEvent(Buffer.from(payload), header)).toThrow();
  });

  it('refuses everything when no secret is set', () => {
    expect(() => service({}, { 'stripe.webhookSecret': undefined }).constructWebhookEvent(Buffer.from(body), sign(body))).toThrow('not configured');
  });
});

describe('charging', () => {
  const pi = { create: jest.fn(async () => ({ id: 'pi_1' })), update: jest.fn(async () => ({})), confirm: jest.fn(async () => ({ id: 'pi_1' })) };
  const charge = { amount: 2500, currency: 'usd', customerId: 'cus_1', paymentMethodId: 'pm_1' };
  beforeEach(() => jest.clearAllMocks());

  it('passes the key that stops a second charge', async () => {
    await service({ paymentIntents: pi }).createPaymentIntent({ ...charge, idempotencyKey: 'inv-1' });
    expect(pi.create).toHaveBeenCalledWith(
      { amount: 2500, currency: 'usd', customer: 'cus_1', payment_method: 'pm_1', off_session: true, confirm: true, metadata: {} },
      { idempotencyKey: 'inv-1' },
    );
  });

  it('retries the same payment, with another card only when one is given', async () => {
    const s = service({ paymentIntents: pi });
    await s.retryPaymentIntent('pi_1');
    await s.retryPaymentIntent('pi_1', 'pm_2');
    expect(pi.update.mock.calls).toEqual([['pi_1', {}], ['pi_1', { payment_method: 'pm_2' }]]);
    expect(pi.create).not.toHaveBeenCalled();
  });

  it('changes the plan on the existing item and charges nothing in between', async () => {
    const subscriptions = { retrieve: jest.fn(async () => ({ items: { data: [{ id: 'si_1' }] } })), update: jest.fn(async () => ({})) };
    await service({ subscriptions }).changeSubscriptionPlan('sub_1', 'price_2');
    expect(subscriptions.update).toHaveBeenCalledWith('sub_1', { items: [{ id: 'si_1', price: 'price_2' }], proration_behavior: 'none' });
  });

  it('cancels at the end of the period, not at once', async () => {
    const subscriptions = { update: jest.fn(async () => ({})) };
    await service({ subscriptions }).cancelSubscription('sub_1');
    expect(subscriptions.update).toHaveBeenCalledWith('sub_1', { cancel_at_period_end: true });
  });
});

describe('payment probe', () => {
  const client = (o: { charges?: boolean; url?: string; status?: string } = {}) => ({
    accounts: { retrieve: jest.fn(async () => ({ charges_enabled: o.charges ?? true })) },
    webhookEndpoints: { list: jest.fn(async () => ({ data: [{ status: o.status ?? 'enabled', url: o.url ?? 'https://x.test/api/billing/webhook' }] })) },
    setupIntents: { create: jest.fn(async () => ({ id: 'seti_1', client_secret: 'made-up' })), cancel: jest.fn(async () => ({})) },
  });
  const realFetch = global.fetch;
  let status = 200;
  beforeEach(() => { status = 200; global.fetch = jest.fn(async () => ({ ok: status === 200, status })) as any; });
  afterEach(() => { global.fetch = realFetch; });
  const problems = async (c: any, key = 'publishable') => (await service(c).probeChannels(key)).filter((r) => r.problem).map((r) => r.check);

  it('is quiet when everything works and leaves nothing behind', async () => {
    const c = client();
    await expect(problems(c)).resolves.toEqual([]);
    expect(c.setupIntents.cancel).toHaveBeenCalledWith('seti_1');
  });

  it('names what is broken', async () => {
    await expect(problems(client({ charges: false }))).resolves.toEqual(['account']);
    await expect(problems(client({ status: 'disabled' }))).resolves.toEqual(['webhook']);
    await expect(problems(client({ url: 'https://x.test/other' }))).resolves.toEqual(['webhook']);
    await expect(problems(client(), '')).resolves.toEqual(['card-form']);
  });

  it('sees keys of two different accounts and still cleans up', async () => {
    status = 401;
    const c = client();
    await expect(problems(c)).resolves.toEqual(['card-form']);
    expect(c.setupIntents.cancel).toHaveBeenCalled();
  });

  it('reports a Stripe outage instead of throwing', async () => {
    const c = client();
    c.accounts.retrieve.mockRejectedValue(new Error('down'));
    await expect(problems(c)).resolves.toEqual(['account']);
  });
});

it('does nothing without a secret key', async () => {
  const s = new StripeService({ get: () => undefined } as any);
  Object.assign(s as any, { logger: { log: jest.fn(), warn: jest.fn() } });
  s.onModuleInit();
  expect(s.isEnabled()).toBe(false);
  await expect(s.createSetupIntent('cus_1')).rejects.toThrow('not configured');
  expect(() => s.getClient()).toThrow('not configured');
});
