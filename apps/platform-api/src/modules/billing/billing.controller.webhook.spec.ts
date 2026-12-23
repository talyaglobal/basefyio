import { BillingController } from './billing.controller';

/**
 * Stripe delivers at least once. The webhook must handle an event exactly
 * once when it succeeds, acknowledge a repeat without re-running it, and
 * fail the delivery (so Stripe retries) when the handler throws.
 */
function build(opts: { seen?: string; handlerThrows?: boolean } = {}) {
  const store = new Map<string, string>();
  if (opts.seen) store.set('stripe:evt:evt_1', opts.seen);
  const client = {
    set: jest.fn(async (key: string, value: string, _ex: string, _ttl: number, nx?: string) => {
      if (nx === 'NX' && store.has(key)) return null;
      store.set(key, value);
      return 'OK';
    }),
    get: jest.fn(async (key: string) => store.get(key) ?? null),
  };
  const redis = { getClient: () => client, del: jest.fn(async (key: string) => void store.delete(key)) };
  const billing = {
    handleInvoicePaid: jest.fn().mockImplementation(() =>
      opts.handlerThrows ? Promise.reject(new Error('db down')) : Promise.resolve(),
    ),
  };
  const stripe = {
    constructWebhookEvent: jest.fn().mockReturnValue({
      id: 'evt_1',
      type: 'invoice.paid',
      data: { object: { id: 'in_1' } },
    }),
  };
  const unused = {} as any;
  const controller = new BillingController(
    billing as any,
    unused,
    unused,
    stripe as any,
    unused,
    unused,
    redis as any,
    unused,
  );
  // Passthrough response: the handler sets the status and returns the body.
  const res = () => {
    const r: any = { statusCode: 200 };
    r.status = (code: number) => ((r.statusCode = code), r);
    return r;
  };
  const req = { rawBody: Buffer.from('{}') } as any;
  return { controller, billing, redis, store, res, req };
}

describe('BillingController.handleWebhook', () => {
  it('handles a fresh event once and remembers it', async () => {
    const { controller, billing, store, res, req } = build();
    const r = res();

    const body = await controller.handleWebhook(req, 'sig', r);

    expect(billing.handleInvoicePaid).toHaveBeenCalledTimes(1);
    expect(r.statusCode).toBe(200);
    expect(body).toEqual({ received: true });
    expect(store.get('stripe:evt:evt_1')).toBe('done');
  });

  it('claims briefly while handling and remembers for days only after success', async () => {
    const { controller, billing, redis, store, res, req } = build();
    const client = redis.getClient();
    let during: string | undefined;
    billing.handleInvoicePaid.mockImplementation(async () => {
      during = store.get('stripe:evt:evt_1');
    });

    await controller.handleWebhook(req, 'sig', res());

    expect(during).toBe('processing');
    expect(client.set).toHaveBeenNthCalledWith(1, 'stripe:evt:evt_1', 'processing', 'EX', 600, 'NX');
    expect(client.set).toHaveBeenNthCalledWith(2, 'stripe:evt:evt_1', 'done', 'EX', 3 * 24 * 60 * 60);
  });

  it('refuses a delivery that meets a running claim, so the retry comes later', async () => {
    const { controller, billing, store, res, req } = build({ seen: 'processing' });
    const r = res();

    await controller.handleWebhook(req, 'sig', r);

    expect(billing.handleInvoicePaid).not.toHaveBeenCalled();
    expect(r.statusCode).toBe(409);
    expect(store.get('stripe:evt:evt_1')).toBe('processing');
  });

  it('handles the retry after a process died mid-handler and its claim ran out', async () => {
    const { controller, billing, store, res, req } = build({ seen: 'processing' });
    // The dead process never released the claim; Redis expires it.
    store.delete('stripe:evt:evt_1');
    const r = res();

    await controller.handleWebhook(req, 'sig', r);

    expect(billing.handleInvoicePaid).toHaveBeenCalledTimes(1);
    expect(r.statusCode).toBe(200);
    expect(store.get('stripe:evt:evt_1')).toBe('done');
  });

  it.each(['done', '1'])('acknowledges a repeat delivery (claim %s) without running the handler again', async (seen) => {
    const { controller, billing, res, req } = build({ seen });
    const r = res();

    const body = await controller.handleWebhook(req, 'sig', r);

    expect(billing.handleInvoicePaid).not.toHaveBeenCalled();
    expect(r.statusCode).toBe(200);
    expect(body).toEqual({ received: true, duplicate: true });
  });

  it('fails the delivery and forgets the event when the handler throws, so the retry is handled', async () => {
    const { controller, redis, store, res, req } = build({ handlerThrows: true });
    const r = res();

    await controller.handleWebhook(req, 'sig', r);

    expect(r.statusCode).toBe(500);
    expect(redis.del).toHaveBeenCalledWith('stripe:evt:evt_1');
    expect(store.has('stripe:evt:evt_1')).toBe(false);
  });

  it('still handles the event when Redis is unavailable', async () => {
    const { controller, billing, redis, res, req } = build();
    (redis.getClient().set as jest.Mock).mockRejectedValueOnce(new Error('ECONNREFUSED'));
    const r = res();

    await controller.handleWebhook(req, 'sig', r);

    expect(billing.handleInvoicePaid).toHaveBeenCalledTimes(1);
    expect(r.statusCode).toBe(200);
  });

  // The global serializer walks whatever a handler returns; the Express
  // response object is cyclic and took the process down on every delivery.
  it('never returns the response object itself', async () => {
    const { controller, res, req } = build();
    const r = res();
    const body = await controller.handleWebhook(req, 'sig', r);
    expect(body).not.toBe(r);
    expect(JSON.stringify(body)).toBe('{"received":true}');
  });
});
