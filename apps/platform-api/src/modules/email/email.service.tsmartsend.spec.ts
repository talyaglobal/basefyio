const ResendCtor = jest.fn();
jest.mock('resend', () => ({ Resend: function (...a: unknown[]) { return (ResendCtor as any)(...a); } }));
jest.mock('nodemailer', () => ({ createTransport: jest.fn() }));

import { EmailService } from './email.service';

/**
 * Platform mail on tsmartsend (#302, #311): sent through the native client,
 * and at startup the sender domain is read so its open/click tracking can be
 * switched off — tracking is a domain switch in tsmartsend, not a mail flag.
 */
const BASE = {
  appUrl: 'https://app.example.test',
  'resend.fromEmail': 'basefyio <noreply@basefyio.com>',
  'resend.replyTo': 'support@basefyio.com',
  'resend.apiKey': 'ts_key',
  'resend.baseUrl': 'https://send.tsmart.ai',
  'mail.transport': 'tsmartsend',
};

function makeService(values: Record<string, unknown> = {}) {
  const all = { ...BASE, ...values } as Record<string, unknown>;
  const metrics = { increment: jest.fn() };
  const svc = new EmailService({ get: (k: string) => all[k] as any } as any, metrics as any);
  return { svc, metrics };
}

type Route = { status?: number; body?: unknown };
function mockApi(routes: Record<string, Route>) {
  const fetchMock = jest.fn(async (url: string, init: any) => {
    const key = `${init?.method ?? 'GET'} ${new URL(url).pathname}`;
    const r = routes[key];
    if (!r) throw new Error(`unexpected ${key}`);
    const status = r.status ?? 200;
    return { ok: status < 300, status, statusText: String(status), json: async () => r.body ?? {} };
  });
  global.fetch = fetchMock as never;
  return fetchMock;
}

const DOMAIN_LIST = { body: { data: [{ id: 'd-other', name: 'buildfyio.com' }, { id: 'd1', name: 'basefyio.com' }] } };
const domain = (over: Record<string, unknown> = {}) => ({
  body: { id: 'd1', name: 'basefyio.com', status: 'verified', open_tracking: false, click_tracking: false, ...over },
});

describe('EmailService on tsmartsend', () => {
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
    jest.clearAllMocks();
  });

  it('switches open and click tracking off on the sender domain at startup', async () => {
    const fetchMock = mockApi({
      'GET /domains': DOMAIN_LIST,
      'GET /domains/d1': domain({ open_tracking: true, click_tracking: true }),
      'PATCH /domains/d1': { body: { id: 'd1' } },
    });
    const { svc } = makeService();
    await svc.onModuleInit();
    const patch = fetchMock.mock.calls.find(([, init]) => init?.method === 'PATCH')!;
    expect(patch[0]).toBe('https://send.tsmart.ai/domains/d1');
    expect(JSON.parse(patch[1].body)).toEqual({ open_tracking: false, click_tracking: false });
    expect(patch[1].headers.authorization).toBe('Bearer ts_key');
    expect(svc.getDeliverability()).toMatchObject({ state: 'ok', detail: expect.stringContaining('tracking off') });
    expect(ResendCtor).not.toHaveBeenCalled();
  });

  it('leaves tracking alone with MAIL_TRACKING=keep, and does not patch when it is already off', async () => {
    let fetchMock = mockApi({ 'GET /domains': DOMAIN_LIST, 'GET /domains/d1': domain({ click_tracking: true }) });
    await makeService({ 'mail.tracking': 'keep' }).svc.onModuleInit();
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(false);

    fetchMock = mockApi({ 'GET /domains': DOMAIN_LIST, 'GET /domains/d1': domain() });
    const { svc } = makeService();
    await svc.onModuleInit();
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(false);
    expect(svc.getDeliverability().state).toBe('ok');
  });

  it('still reports mail as working when the key may not change the domain', async () => {
    mockApi({
      'GET /domains': DOMAIN_LIST,
      'GET /domains/d1': domain({ open_tracking: true }),
      'PATCH /domains/d1': { status: 403, body: { name: 'invalid_permission', message: 'no' } },
    });
    const { svc } = makeService();
    await svc.onModuleInit();
    expect(svc.getDeliverability()).toMatchObject({ state: 'ok', detail: expect.stringContaining('tracking still on') });
  });

  it('condemns a revoked key and an unverified sender domain, but not a sending-only key', async () => {
    mockApi({ 'GET /domains': { status: 403, body: { name: 'invalid_api_key', message: 'revoked' } } });
    const bad = makeService();
    await bad.svc.onModuleInit();
    expect(bad.svc.getDeliverability().state).toBe('failing');
    expect(bad.metrics.increment).toHaveBeenCalledWith('email_provider_rejected');

    mockApi({ 'GET /domains': DOMAIN_LIST, 'GET /domains/d1': domain({ status: 'partially_verified' }) });
    const unverified = makeService();
    await unverified.svc.onModuleInit();
    expect(unverified.svc.getDeliverability()).toMatchObject({ state: 'failing', detail: expect.stringContaining('partially_verified') });

    mockApi({ 'GET /domains': { status: 401, body: { name: 'restricted_api_key', message: 'full access needed' } } });
    const limited = makeService();
    await limited.svc.onModuleInit();
    expect(limited.svc.getDeliverability().state).toBe('ok');

    global.fetch = jest.fn().mockRejectedValue(new Error('ECONNRESET')) as never;
    const offline = makeService();
    await offline.svc.onModuleInit();
    expect(offline.svc.getDeliverability().state).toBe('unchecked');
  });

  it('sends through POST /emails with reply-to, a text part and the announcement headers', async () => {
    const fetchMock = mockApi({ 'POST /emails': { body: { id: 'em1' } } });
    const { svc, metrics } = makeService();
    const headers = { 'List-Unsubscribe': '<https://x/u>' };
    await expect(
      svc.sendAnnouncement({ to: 'a@example.test', subject: 'News', html: '<p>Hello <b>there</b></p>', from: 'basefyio <news@basefyio.com>', headers }),
    ).resolves.toEqual({ id: 'em1' });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://send.tsmart.ai/emails');
    const body = JSON.parse(init.body);
    expect(body).toMatchObject({
      from: 'basefyio <news@basefyio.com>',
      to: ['a@example.test'],
      subject: 'News',
      reply_to: 'support@basefyio.com',
      headers,
    });
    expect(body.text).toContain('Hello');
    expect(init.headers['idempotency-key']).toEqual(expect.any(String));
    expect(metrics.increment).toHaveBeenCalledWith('email_sent');
  });

  it('returns null on a refused send; only a refusal that stops every mail marks mail as failing', async () => {
    mockApi({ 'POST /emails': { status: 422, body: { name: 'validation_error', message: 'bad to' } } });
    const one = makeService();
    await expect(one.svc.sendRawHtml('x', 's', '<p>x</p>')).resolves.toBeNull();
    expect(one.svc.getDeliverability().state).not.toBe('failing');
    expect(one.metrics.increment).toHaveBeenCalledWith('email_send_failed');

    mockApi({ 'POST /emails': { status: 403, body: { name: 'domain_not_verified', message: 'dkim missing' } } });
    const all = makeService();
    await expect(all.svc.sendRawHtml('a@example.test', 's', '<p>x</p>')).resolves.toBeNull();
    expect(all.svc.getDeliverability().state).toBe('failing');
  });
});
