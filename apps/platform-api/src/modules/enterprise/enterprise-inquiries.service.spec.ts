import { BadRequestException, HttpException, Logger } from '@nestjs/common';
import { EnterpriseInquiriesService } from './enterprise-inquiries.service';
import { EnterpriseInquiriesController } from './enterprise-inquiries.controller';

const BUILDING = 'A logistics platform with realtime tracking for 40 depots.';

function answers(extra: Record<string, unknown> = {}) {
  return {
    name: 'Ana Yılmaz',
    email: 'Ana@Example.com',
    company: 'Acme Ltd',
    building: BUILDING,
    projects: '6-20',
    turnstileToken: 'tok',
    ...extra,
  };
}

function setup(opts: { redisCounts?: number[]; redisDown?: boolean; notify?: jest.Mock; notifyEmails?: string } = {}) {
  const counts = [...(opts.redisCounts ?? [])];
  const redisClient = {
    eval: jest.fn(async () => {
      if (opts.redisDown) throw new Error('down');
      return counts.length ? counts.shift() : 1;
    }),
    ttl: jest.fn(async () => 1800),
  };
  const email = {
    sendEnterpriseInquiryNotification: opts.notify ?? jest.fn(async () => ({ data: { id: 'm1' } })),
    sendEnterpriseInquiryReceived: jest.fn(async () => ({ data: { id: 'm2' } })),
  };
  const turnstile = { assertHuman: jest.fn(async () => undefined) };
  const config = {
    get: jest.fn((k: string) => (k === 'enterprise' ? { notifyEmails: opts.notifyEmails ?? 'sales@example.test, ops@example.test' } : undefined)),
  };
  const service = new EnterpriseInquiriesService(
    email as any,
    { getClient: () => redisClient } as any,
    turnstile as any,
    config as any,
  );
  return { service, email: email as any, turnstile: turnstile as any, redisClient: redisClient as any };
}

const submit = (s: EnterpriseInquiriesService, body: Record<string, unknown> = answers(), ip: string | null = '203.0.113.9') =>
  s.submit({ body, ip });

let logs: string[];
beforeEach(() => {
  logs = [];
  for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
    jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(' '));
    });
  }
});
afterEach(() => jest.restoreAllMocks());

describe('EnterpriseInquiriesService.submit', () => {
  it('mails every sales recipient, then the requester copy, and returns the reference', async () => {
    const { service, email, turnstile } = setup();
    const res = await submit(service);
    expect(res.reference).toMatch(/^EQ-[0-9A-HJKMNP-TV-Z]{6}$/);
    expect(new Date(res.receivedAt).toISOString()).toBe(res.receivedAt);
    expect(turnstile.assertHuman).toHaveBeenCalledWith('tok', '203.0.113.9', 'enterprise');
    expect(email.sendEnterpriseInquiryNotification).toHaveBeenCalledTimes(2);
    expect(email.sendEnterpriseInquiryNotification.mock.calls.map((c: any[]) => c[0])).toEqual(['sales@example.test', 'ops@example.test']);
    expect(email.sendEnterpriseInquiryNotification.mock.calls[0][1]).toMatchObject({
      reference: res.reference,
      name: 'Ana Yılmaz',
      email: 'ana@example.com',
      company: 'Acme Ltd',
      building: BUILDING,
      projects: '6-20',
      stack: null,
    });
    expect(email.sendEnterpriseInquiryReceived).toHaveBeenCalledWith('ana@example.com', { reference: res.reference }, { locale: null });
    expect(logs).toContain(`Enterprise inquiry ${res.reference} received`);
  });

  it('never writes the address or the free text to the logs', async () => {
    const { service, email } = setup();
    email.sendEnterpriseInquiryReceived.mockRejectedValueOnce(new Error('provider down'));
    await submit(service);
    const failing = setup({ notify: jest.fn(async () => null) });
    await submit(failing.service).catch(() => undefined);
    await submit(setup().service, answers({ email: 'bad' })).catch(() => undefined);
    await submit(setup().service, answers({ fax: 'x' }));
    const all = logs.join('\n').toLowerCase();
    expect(all).not.toContain('ana@example.com');
    expect(all).not.toContain('logistics platform');
    expect(all).not.toContain('acme');
    expect(all).not.toContain('yılmaz');
  });

  it('honeypot: answers like a success, sends nothing, still counts the address', async () => {
    const { service, email, turnstile, redisClient } = setup();
    const res = await submit(service, answers({ fax: 'buy now' }));
    expect(res.reference).toMatch(/^EQ-/);
    expect(email.sendEnterpriseInquiryNotification).not.toHaveBeenCalled();
    expect(email.sendEnterpriseInquiryReceived).not.toHaveBeenCalled();
    expect(turnstile.assertHuman).not.toHaveBeenCalled();
    expect(redisClient.eval).toHaveBeenCalledTimes(1);
    expect(redisClient.eval.mock.calls[0][2]).toBe('rl:enterprise:inquiry:203.0.113.9');
  });

  it('refuses the sixth request from one address in an hour with 429', async () => {
    const { service, email, turnstile } = setup({ redisCounts: [6] });
    const err = await submit(service).catch((e) => e);
    expect(err).toBeInstanceOf(HttpException);
    expect(err.getStatus()).toBe(429);
    expect(err.getResponse()).toMatchObject({ code: 'rate_limited', details: { retryAfterSeconds: 1800 } });
    expect(turnstile.assertHuman).not.toHaveBeenCalled();
    expect(email.sendEnterpriseInquiryNotification).not.toHaveBeenCalled();
  });

  it('refuses the fourth request for one e-mail in a day with 429 (keyed on a hash)', async () => {
    const { service, email, redisClient } = setup({ redisCounts: [1, 4] });
    const err = await submit(service).catch((e) => e);
    expect(err.getStatus()).toBe(429);
    expect(err.getResponse()).toMatchObject({ code: 'rate_limited', message: expect.stringContaining('e-mail address') });
    const key = redisClient.eval.mock.calls[1][2] as string;
    expect(key).toMatch(/^enterprise:inquiry:addr:[0-9a-f]{64}$/);
    expect(key).not.toContain('ana');
    expect(email.sendEnterpriseInquiryNotification).not.toHaveBeenCalled();
  });

  it('stays usable while Redis is down', async () => {
    const { service, email } = setup({ redisDown: true });
    await expect(submit(service)).resolves.toMatchObject({ reference: expect.stringMatching(/^EQ-/) });
    expect(email.sendEnterpriseInquiryNotification).toHaveBeenCalled();
  });

  it('a refused human check stops before anything is sent', async () => {
    const { service, email, turnstile } = setup();
    turnstile.assertHuman.mockRejectedValueOnce(new BadRequestException({ code: 'captcha_failed' }));
    await expect(submit(service)).rejects.toBeInstanceOf(BadRequestException);
    expect(email.sendEnterpriseInquiryNotification).not.toHaveBeenCalled();
  });

  it('validation errors are 400 validation_failed with one sentence per field', async () => {
    const { service, email } = setup();
    const err = await submit(service, { email: 'nope', projects: 'lots', name: 7 }).catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    const r = err.getResponse();
    expect(r.code).toBe('validation_failed');
    expect(Object.keys(r.details).sort()).toEqual(['building', 'company', 'email', 'name', 'projects']);
    expect(email.sendEnterpriseInquiryNotification).not.toHaveBeenCalled();
  });

  it('502 inquiry_not_delivered when no recipient got the mail (null results), and no confirmation', async () => {
    const { service, email } = setup({ notify: jest.fn(async () => null) });
    const err = await submit(service).catch((e) => e);
    expect(err).toBeInstanceOf(HttpException);
    expect(err.getStatus()).toBe(502);
    expect(err.getResponse()).toMatchObject({ statusCode: 502, code: 'inquiry_not_delivered', message: expect.stringContaining('support@talyasmart.com') });
    expect(email.sendEnterpriseInquiryReceived).not.toHaveBeenCalled();
  });

  it('502 when every send throws, and no confirmation', async () => {
    const { service, email } = setup({ notify: jest.fn(async () => { throw new Error('smtp down'); }) });
    const err = await submit(service).catch((e) => e);
    expect(err.getStatus()).toBe(502);
    expect(email.sendEnterpriseInquiryReceived).not.toHaveBeenCalled();
  });

  it('succeeds when at least one recipient got it', async () => {
    const notify = jest.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({ data: { id: 'm1' } });
    const { service, email } = setup({ notify });
    await expect(submit(service)).resolves.toMatchObject({ reference: expect.any(String) });
    expect(email.sendEnterpriseInquiryReceived).toHaveBeenCalled();
  });

  it('a failed confirmation does not fail the request', async () => {
    const { service, email } = setup();
    email.sendEnterpriseInquiryReceived.mockRejectedValueOnce(new Error('x'));
    await expect(submit(service)).resolves.toMatchObject({ reference: expect.any(String) });
  });
});

describe('EnterpriseInquiriesController', () => {
  it('passes the body and the client address', async () => {
    const inquiries = { submit: jest.fn(async () => ({ reference: 'EQ-ABC123', receivedAt: 'x' })) };
    const ctl = new EnterpriseInquiriesController(inquiries as any);
    await ctl.submit({ name: 'x' }, { ip: '198.51.100.1' } as any);
    expect(inquiries.submit).toHaveBeenCalledWith({ body: { name: 'x' }, ip: '198.51.100.1' });
    await ctl.submit([1, 2] as any, {} as any);
    expect(inquiries.submit).toHaveBeenLastCalledWith({ body: {}, ip: null });
  });
});
