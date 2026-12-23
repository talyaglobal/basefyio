import { BadRequestException, HttpException, NotFoundException, PayloadTooLargeException } from '@nestjs/common';
import { lastValueFrom, throwError } from 'rxjs';
import { CareersService } from './careers.service';
import { CvUploadErrorsInterceptor, CareersAcceptingGuard } from './careers-public.controller';
import { CAREERS_BUCKET, CAREERS_NOTICE_VERSION } from './careers.constants';

const PDF = Buffer.from('%PDF-1.7\n%\xe2\xe3\xcf\xd3\nbody', 'latin1');
const POSTING = { id: 'p1', title: 'Backend Engineer' };

function answers(extra: Record<string, unknown> = {}) {
  return {
    fullName: 'Ana Yılmaz',
    email: 'Ana@Example.com',
    location: 'Izmir, Türkiye',
    githubUrl: 'ana-dev',
    proudOf: 'I built a scheduler that '.repeat(6),
    consentNotice: 'true',
    ...extra,
  };
}

function setup(opts: { accepting?: boolean; posting?: unknown; duplicate?: boolean; redisCounts?: number[]; insertError?: unknown } = {}) {
  const counts = [...(opts.redisCounts ?? [])];
  const redisClient = {
    eval: jest.fn(async () => (counts.length ? counts.shift() : 1)),
    ttl: jest.fn(async () => 1800),
  };
  const created: any[] = [];
  const tx = {
    $executeRaw: jest.fn(async () => 1),
    jobApplication: {
      findFirst: jest.fn(async () => null),
      create: jest.fn(async ({ data }: any) => {
        if (opts.insertError) throw opts.insertError;
        const row = { ...data, status: 'NEW', createdAt: new Date('2026-12-15T10:00:00Z') };
        created.push(row);
        return row;
      }),
    },
    jobApplicationEvent: { create: jest.fn(async () => ({})) },
  };
  const prisma = {
    jobPosting: {
      findMany: jest.fn(async () => []),
      findFirst: jest.fn(async () => (opts.posting === undefined ? POSTING : opts.posting)),
    },
    jobApplication: { findFirst: jest.fn(async () => (opts.duplicate ? { id: 'old' } : null)) },
    user: { findMany: jest.fn(async () => [{ id: 'root1' }]) },
    $transaction: jest.fn(async (fn: any) => fn(tx)),
  };
  const storage = {
    ensurePlatformBucket: jest.fn(async () => undefined),
    putPlatformObject: jest.fn(async () => undefined),
    removePlatformObject: jest.fn(async () => undefined),
  };
  const email = {
    sendJobApplicationNotification: jest.fn(async () => null),
    sendJobApplicationReceived: jest.fn(async () => null),
  };
  const realtime = { publish: jest.fn(async () => undefined) };
  const flags = { isEnabled: jest.fn(async () => opts.accepting ?? true) };
  const turnstile = { assertHuman: jest.fn(async () => undefined) };
  const config = {
    get: jest.fn((k: string) =>
      k === 'careers'
        ? { notifyEmails: 'hire@example.test, ops@example.test', retentionDays: 180, talentPoolDays: 730, ipHashSecret: 'k' }
        : k === 'websiteUrl'
          ? 'https://basefyio.test'
          : 'https://app.basefyio.test',
    ),
  };
  const service = new CareersService(
    prisma as any,
    storage as any,
    email as any,
    { getClient: () => redisClient } as any,
    realtime as any,
    flags as any,
    turnstile as any,
    config as any,
  );
  const m = (x: unknown) => x as any;
  return { service, prisma: m(prisma), tx: m(tx), storage: m(storage), email: m(email), realtime: m(realtime), flags: m(flags), turnstile: m(turnstile), redisClient: m(redisClient), created };
}

const apply = (s: CareersService, extra: Partial<Parameters<CareersService['apply']>[0]> = {}) =>
  s.apply({
    slug: 'backend-engineer',
    body: answers(),
    file: { buffer: PDF, originalname: 'Ana CV.pdf' },
    ip: '203.0.113.7',
    userAgent: 'test-agent',
    ...extra,
  });

const flush = () => new Promise((r) => setImmediate(r));

describe('careers intake (plan §8.2)', () => {
  it('flag off: 404 careers_closed, from the guard and from the service, nothing read or stored', async () => {
    const t = setup({ accepting: false });
    const guard = new CareersAcceptingGuard(t.flags as any);
    const g = await guard.canActivate().catch((e) => e);
    expect(g).toBeInstanceOf(NotFoundException);
    expect(g.getResponse()).toMatchObject({ code: 'careers_closed' });
    const err = await apply(t.service).catch((e) => e);
    expect(err.getResponse()).toMatchObject({ code: 'careers_closed' });
    expect(t.redisClient.eval).not.toHaveBeenCalled();
    expect(t.storage.putPlatformObject).not.toHaveBeenCalled();
  });

  it('honeypot: a normal-looking 201 answer, nothing stored, no mail, no human check', async () => {
    const t = setup();
    const res = await apply(t.service, { body: answers({ fax: '+1 555 0100' }) });
    expect(res.reference).toMatch(/^BF-[0-9A-Z]{6}$/);
    expect(typeof res.receivedAt).toBe('string');
    expect(t.turnstile.assertHuman).not.toHaveBeenCalled();
    expect(t.storage.putPlatformObject).not.toHaveBeenCalled();
    expect(t.prisma.$transaction).not.toHaveBeenCalled();
    await flush();
    expect(t.email.sendJobApplicationReceived).not.toHaveBeenCalled();
  });

  it('per-address limit: the sixth application in an hour is 429 rate_limited with the wait', async () => {
    const t = setup({ redisCounts: [6] });
    const err = await apply(t.service).catch((e) => e);
    expect(err).toBeInstanceOf(HttpException);
    expect(err.getStatus()).toBe(429);
    expect(err.getResponse()).toMatchObject({ code: 'rate_limited', details: { retryAfterSeconds: 1800 } });
    expect(t.turnstile.assertHuman).not.toHaveBeenCalled();
  });

  it('checks Turnstile with the careers action and the client address', async () => {
    const t = setup();
    await apply(t.service, { body: answers({ turnstileToken: 'tok' }) });
    expect(t.turnstile.assertHuman).toHaveBeenCalledWith('tok', '203.0.113.7', 'careers');
  });

  it('validation: 400 with one message per field, before the posting is looked up', async () => {
    const t = setup();
    const err = await apply(t.service, { body: { email: 'x' }, file: null }).catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    const res = err.getResponse();
    expect(res.code).toBe('validation_failed');
    expect(Object.keys(res.details)).toEqual(expect.arrayContaining(['fullName', 'email', 'location', 'proudOf', 'consentNotice', 'cv']));
    expect(t.prisma.jobPosting.findFirst).not.toHaveBeenCalled();
  });

  it('the posting must be published and open', async () => {
    const t = setup({ posting: null });
    const err = await apply(t.service).catch((e) => e);
    expect(err).toBeInstanceOf(NotFoundException);
    expect(err.getResponse()).toMatchObject({ code: 'posting_not_found' });
    expect(t.prisma.jobPosting.findFirst.mock.calls[0][0].where).toMatchObject({ slug: 'backend-engineer', status: 'PUBLISHED', deletedAt: null });
  });

  it('wrong file type: 415 unsupported_file, decided from the bytes not the name', async () => {
    const t = setup();
    const err = await apply(t.service, { file: { buffer: Buffer.from('<html>hi</html>'), originalname: 'cv.pdf' } }).catch((e) => e);
    expect(err.getStatus()).toBe(415);
    expect(err.getResponse()).toMatchObject({ code: 'unsupported_file' });
    expect(t.storage.putPlatformObject).not.toHaveBeenCalled();
  });

  it('too large: multer\'s 413 becomes file_too_large; other multer errors invalid_upload', async () => {
    const i = new CvUploadErrorsInterceptor();
    const big: any = await lastValueFrom(i.intercept({} as any, { handle: () => throwError(() => new PayloadTooLargeException('File too large')) })).catch((e) => e);
    expect(big.getStatus()).toBe(413);
    expect(big.getResponse()).toMatchObject({ code: 'file_too_large' });
    const odd: any = await lastValueFrom(i.intercept({} as any, { handle: () => throwError(() => new BadRequestException('Unexpected field')) })).catch((e) => e);
    expect(odd.getResponse()).toMatchObject({ code: 'invalid_upload' });
    const ours = new BadRequestException({ code: 'validation_failed', message: 'x' });
    expect(await lastValueFrom(i.intercept({} as any, { handle: () => throwError(() => ours) })).catch((e) => e)).toBe(ours);
  });

  it('duplicate: same e-mail and role within 60 days is 409 already_applied', async () => {
    const t = setup({ duplicate: true });
    const err = await apply(t.service).catch((e) => e);
    expect(err.getStatus()).toBe(409);
    expect(err.getResponse()).toMatchObject({ code: 'already_applied' });
    const where = t.prisma.jobApplication.findFirst.mock.calls[0][0].where;
    expect(where).toMatchObject({ postingId: 'p1', email: 'ana@example.com' });
    expect(t.storage.putPlatformObject).not.toHaveBeenCalled();
  });

  it('per e-mail cap: the fourth application in a day is 429 rate_limited', async () => {
    const t = setup({ redisCounts: [1, 4] });
    const err = await apply(t.service).catch((e) => e);
    expect(err.getStatus()).toBe(429);
    expect(err.getResponse()).toMatchObject({ code: 'rate_limited' });
    // The e-mail is never a Redis key in clear text.
    expect(t.redisClient.eval.mock.calls[1][2]).toMatch(/^careers:apply:addr:[0-9a-f]{64}$/);
  });

  it('Redis down: the form stays usable (the caps fail open)', async () => {
    const t = setup();
    t.redisClient.eval.mockRejectedValue(new Error('down'));
    await expect(apply(t.service)).resolves.toMatchObject({ reference: expect.stringMatching(/^BF-/) });
  });

  it('happy path: object then row, server-chosen key, sniffed type, hashed address, 201 answer, then mail and bell', async () => {
    const t = setup();
    const res = await apply(t.service, { body: answers({ talentPoolConsent: 'on' }) });
    expect(res).toEqual({ reference: expect.stringMatching(/^BF-[0-9A-Z]{6}$/), receivedAt: '2026-12-15T10:00:00.000Z' });

    const [bucket, key, buf, mime] = t.storage.putPlatformObject.mock.calls[0];
    expect(bucket).toBe(CAREERS_BUCKET);
    expect(key).toMatch(/^[0-9a-f-]{36}\/[0-9a-f]{16}\.pdf$/);
    expect(buf).toBe(PDF);
    expect(mime).toBe('application/pdf');
    expect(t.storage.putPlatformObject.mock.invocationCallOrder[0]).toBeLessThan(t.tx.jobApplication.create.mock.invocationCallOrder[0]);

    const row = t.created[0];
    expect(row).toMatchObject({
      id: key.split('/')[0],
      postingId: 'p1',
      postingTitle: 'Backend Engineer',
      email: 'ana@example.com',
      githubUrl: 'https://github.com/ana-dev',
      cvKey: key,
      cvFileName: 'Ana CV.pdf',
      cvMime: 'application/pdf',
      cvSize: PDF.length,
      consentNoticeVersion: CAREERS_NOTICE_VERSION,
      talentPoolConsent: true,
      userAgent: 'test-agent',
    });
    expect(row.ipHash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.ipHash).not.toContain('203.0.113.7');
    const days = (row.retainUntil.getTime() - row.consentNoticeAt.getTime()) / 86400000;
    expect(Math.round(days)).toBe(730);
    expect(t.tx.$executeRaw).toHaveBeenCalled();
    expect(t.tx.jobApplicationEvent.create).toHaveBeenCalledWith({ data: expect.objectContaining({ kind: 'created', toStatus: 'NEW' }) });

    await flush();
    expect(t.email.sendJobApplicationNotification).toHaveBeenCalledTimes(2);
    expect(t.email.sendJobApplicationNotification.mock.calls.map((c: any[]) => c[0])).toEqual(['hire@example.test', 'ops@example.test']);
    expect(t.email.sendJobApplicationNotification.mock.calls[0][1]).toMatchObject({
      reference: res.reference,
      consoleUrl: expect.stringContaining('/console/careers?application='),
    });
    expect(t.email.sendJobApplicationReceived).toHaveBeenCalledWith('ana@example.com', expect.objectContaining({ privacyUrl: 'https://basefyio.test/careers/privacy' }), { locale: null });
    const bell = t.realtime.publish.mock.calls[0][0];
    expect(bell).toMatchObject({ entityType: 'job_application', action: 'created', userIds: ['root1'] });
    expect(JSON.stringify(bell.payload)).not.toMatch(/Ana|example\.com/);
  });

  it('without talent-pool consent the application is kept 180 days', async () => {
    const t = setup();
    await apply(t.service);
    const row = t.created[0];
    expect(Math.round((row.retainUntil.getTime() - row.consentNoticeAt.getTime()) / 86400000)).toBe(180);
  });

  it('open application: no posting, title snapshot, "interest" required', async () => {
    const t = setup();
    const err = await apply(t.service, { slug: 'open-application' }).catch((e) => e);
    expect(err.getResponse().details).toHaveProperty('interest');
    await apply(t.service, { slug: 'open-application', body: answers({ interest: 'The SQL editor.' }) });
    expect(t.created[0]).toMatchObject({ postingId: null, postingTitle: 'Open application', interest: 'The SQL editor.' });
    expect(t.prisma.jobPosting.findFirst).not.toHaveBeenCalled();
  });

  it('a failed row write removes the stored CV (no orphan object)', async () => {
    const t = setup({ insertError: new Error('db down') });
    await expect(apply(t.service)).rejects.toThrow('db down');
    const key = t.storage.putPlatformObject.mock.calls[0][1];
    expect(t.storage.removePlatformObject).toHaveBeenCalledWith(CAREERS_BUCKET, key);
  });

  it('storage down: a clean 503 storage_unavailable, no row written, nothing personal in the message', async () => {
    const t = setup();
    t.storage.putPlatformObject.mockRejectedValue(Object.assign(new Error('connect ECONNREFUSED 10.0.0.5:9000'), { code: 'ECONNREFUSED' }));
    const err = await apply(t.service).catch((e) => e);
    expect(err.getStatus()).toBe(503);
    expect(err.getResponse()).toMatchObject({ code: 'storage_unavailable', details: { retryAfterSeconds: 60 } });
    expect(JSON.stringify(err.getResponse())).not.toMatch(/ECONNREFUSED|10\.0\.0\.5|ana@example/i);
    expect(t.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('a reference collision is retried with a fresh reference', async () => {
    const t = setup();
    let first = true;
    t.tx.jobApplication.create.mockImplementation(async ({ data }: any) => {
      if (first) {
        first = false;
        throw Object.assign(new Error('unique'), { code: 'P2002', meta: { target: ['reference'] } });
      }
      return { ...data, status: 'NEW', createdAt: new Date() };
    });
    await expect(apply(t.service)).resolves.toMatchObject({ reference: expect.any(String) });
    expect(t.prisma.$transaction).toHaveBeenCalledTimes(2);
    expect(t.storage.removePlatformObject).not.toHaveBeenCalled();
  });

  it('a mail failure never fails the request', async () => {
    const t = setup();
    t.email.sendJobApplicationNotification.mockRejectedValue(new Error('smtp'));
    t.email.sendJobApplicationReceived.mockRejectedValue(new Error('smtp'));
    t.realtime.publish.mockRejectedValue(new Error('bus'));
    await expect(apply(t.service)).resolves.toMatchObject({ reference: expect.any(String) });
    await flush();
  });
});

describe('public postings', () => {
  it('lists only open postings, without the Markdown bodies or ids', async () => {
    const t = setup();
    t.prisma.jobPosting.findMany.mockResolvedValue([
      { id: 'p1', slug: 'backend-engineer', title: 'Backend Engineer', team: 'Platform', location: 'Izmir', workMode: 'HYBRID', employmentType: 'FULL_TIME', compensation: null, summary: 's', about: 'a', responsibilities: 'r', requirements: 'q', niceToHave: null, offer: null, status: 'PUBLISHED', publishedAt: new Date('2026-12-01'), closesAt: null } as any,
    ]);
    const res = await t.service.listPostings();
    expect(res.accepting).toBe(true);
    expect(res.items[0]).toEqual(expect.objectContaining({ slug: 'backend-engineer', publishedAt: '2026-12-01T00:00:00.000Z' }));
    expect(res.items[0]).not.toHaveProperty('id');
    expect(res.items[0]).not.toHaveProperty('about');
    expect(t.prisma.jobPosting.findMany.mock.calls[0][0].where).toMatchObject({ status: 'PUBLISHED', deletedAt: null });
  });

  it('open-application answers a built-in posting only while accepting', async () => {
    const on = setup();
    await expect(on.service.getPosting('open-application')).resolves.toMatchObject({ title: 'Open application', openApplication: true });
    const off = setup({ accepting: false });
    await expect(off.service.getPosting('open-application')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('an unknown or malformed slug is 404 without a query', async () => {
    const t = setup({ posting: null });
    await expect(t.service.getPosting('../etc')).rejects.toBeInstanceOf(NotFoundException);
    expect(t.prisma.jobPosting.findFirst).not.toHaveBeenCalled();
  });
});

describe('the language of the applicant', () => {
  it('is stored and used for the applicant’s copy', async () => {
    const t = setup();
    await apply(t.service, { body: answers({ locale: 'tr' }) });
    await flush();
    expect(t.tx.jobApplication.create.mock.calls[0][0].data.locale).toBe('tr');
    expect(t.email.sendJobApplicationReceived).toHaveBeenCalledWith('ana@example.com', expect.anything(), { locale: 'tr' });
  });

  it('is refused when unknown, with nothing stored', async () => {
    const t = setup();
    const err = await apply(t.service, { body: answers({ locale: 'xx' }) }).catch((e) => e);
    expect(err.getStatus()).toBe(400);
    expect(err.getResponse()).toMatchObject({ code: 'validation_failed', details: { locale: expect.any(String) } });
    expect(t.tx.jobApplication.create).not.toHaveBeenCalled();
  });
});
