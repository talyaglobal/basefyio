import { BadRequestException, HttpException } from '@nestjs/common';
import { createHash } from 'crypto';
import { ProjectSdkAuthService } from './project-sdk-auth.service';
import { ProjectMagicLinkController } from './project-magic-link.controller';

/**
 * #564 / #566: the magic-link mail linked to `magic-link-callback?otp=<6 digits>&apikey=<anon key>`.
 * The six digits could be guessed without a per-IP limit, a right guess answered with the user's
 * id and address, and the anon key travelled in every forwarded mail.
 */
const sha = (v: string) => createHash('sha256').update(v).digest('hex');
const emailHash = (e: string) => sha(e.trim().toLowerCase()).slice(0, 32);
const ANON = 'bf_anon_0123456789abcdef0123456789abcdef';

function build() {
  const store = new Map<string, string>();
  const redis = {
    get: jest.fn(async (k: string) => store.get(k) ?? null),
    set: jest.fn(async (k: string, v: string) => void store.set(k, v)),
    del: jest.fn(async (k: string) => void store.delete(k)),
    getdel: jest.fn(async (k: string) => {
      const v = store.get(k) ?? null;
      store.delete(k);
      return v;
    }),
    hit: jest.fn(async (k: string, _windowSeconds: number) => {
      const n = Number(store.get(k) ?? 0) + 1;
      store.set(k, String(n));
      return n;
    }),
    expire: jest.fn(async () => undefined),
  };
  const svc: any = Object.create(ProjectSdkAuthService.prototype);
  svc.redis = redis;
  svc.logger = { warn: jest.fn(), log: jest.fn(), debug: jest.fn() };
  svc.config = { get: (k: string) => (k === 'publicApiUrl' ? 'https://api.example.com' : undefined) };
  svc.keycloak = {
    findUserInRealm: jest.fn(async () => ({ id: 'u1', email: 'ada@example.com' })),
    isAnonymousUser: jest.fn(() => false),
    getRealmUserById: jest.fn(async () => ({ id: 'u1', email: 'ada@example.com', emailVerified: true })),
    setEmailVerified: jest.fn(async () => undefined),
  };
  svc.getProject = jest.fn(async () => ({ id: 'p1', name: 'P', keycloakRealm: 'r', anonKey: ANON }));
  svc.sendEmail = jest.fn(async () => undefined);
  return { svc, store, redis };
}

/** Sends a magic link and returns the URL, the code and the token from the mail. */
async function mailed(svc: any) {
  await svc.sendMagicLink('p1', 'ada@example.com');
  const vars = svc.sendEmail.mock.calls.at(-1)[4] as { otp: string; magic_link_url: string };
  const url = new URL(vars.magic_link_url);
  return { url, otp: vars.otp, token: url.searchParams.get('token')! };
}

const OLD_CODE = { userId: 'u1', realmName: 'r', projectId: 'p1', emailHash: emailHash('ada@example.com') };

describe('#566: the link in the mail', () => {
  it('carries a long random token and no API key', async () => {
    const { svc, store } = build();
    const { url, otp, token } = await mailed(svc);
    expect(url.origin + url.pathname).toBe('https://api.example.com/api/rest/v1/auth/magic-link/confirm');
    expect([...url.searchParams.keys()]).toEqual(['token']);
    expect(url.toString()).not.toContain(ANON);
    expect(url.toString()).not.toContain(otp);
    expect(token.length).toBeGreaterThanOrEqual(43);
    // The code for typing into the app is still in the mail, bound to the link.
    const code = JSON.parse(store.get(`magic_link:p1:${otp}`)!);
    expect(code.linkHash).toBe(sha(token));
    expect(JSON.parse(store.get(`magic_link_token:${sha(token)}`)!)).toEqual({ projectId: 'p1', otp });
  });
});

describe('#564: the token link', () => {
  it('confirms once, names no user, and spends the code with it', async () => {
    const { svc, store } = build();
    svc.keycloak.getRealmUserById.mockResolvedValue({ id: 'u1', email: 'ada@example.com', emailVerified: false });
    svc.dropUnprovenPassword = jest.fn(async () => undefined);
    const { otp, token } = await mailed(svc);
    const res = await svc.confirmMagicLinkToken(token, '198.51.100.7');
    expect(res).toEqual({ message: 'Magic link verified', emailVerified: true });
    expect(JSON.stringify(res)).not.toMatch(/u1|ada@example\.com/);
    expect(svc.keycloak.setEmailVerified).toHaveBeenCalledWith('r', 'u1');
    expect(store.has(`magic_link:p1:${otp}`)).toBe(false);
    await expect(svc.confirmMagicLinkToken(token, '198.51.100.7')).rejects.toBeInstanceOf(BadRequestException);
  });

  it('does not spend a code that has since been mailed with another link', async () => {
    const { svc, store } = build();
    const { otp, token } = await mailed(svc);
    store.set(`magic_link:p1:${otp}`, JSON.stringify({ ...OLD_CODE, linkHash: sha('another-link') }));
    await expect(svc.confirmMagicLinkToken(token, '198.51.100.7')).rejects.toBeInstanceOf(BadRequestException);
    expect(store.has(`magic_link:p1:${otp}`)).toBe(true);
    expect(svc.keycloak.setEmailVerified).not.toHaveBeenCalled();
  });

  it('counts unknown tokens per client IP: 429 with Retry-After after twenty', async () => {
    const { svc } = build();
    const { token } = await mailed(svc);
    for (let i = 0; i < 20; i++) {
      await expect(svc.confirmMagicLinkToken(`x${'a'.repeat(42)}${i}`, '203.0.113.5')).rejects.toBeInstanceOf(BadRequestException);
    }
    const err = await svc.confirmMagicLinkToken(token, '203.0.113.5').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpException);
    expect(err.getStatus()).toBe(429);
    expect(err.getResponse().details.retryAfterSeconds).toBeGreaterThan(0);
    // Another address is not held back, and the real link still works there.
    await expect(svc.confirmMagicLinkToken(token, '198.51.100.7')).resolves.toMatchObject({ emailVerified: true });
  });

  it('refuses a malformed token without a lookup', async () => {
    const { svc, redis } = build();
    await expect(svc.confirmMagicLinkToken('123456', '198.51.100.7')).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.confirmMagicLinkToken(undefined, '198.51.100.7')).rejects.toBeInstanceOf(BadRequestException);
    expect(redis.getdel).not.toHaveBeenCalled();
  });
});

describe('#564: the code', () => {
  it('a bare code answers without the user id or address', async () => {
    const { svc } = build();
    const { otp } = await mailed(svc);
    const res = await svc.verifyMagicLink('p1', otp, undefined, { clientIp: '198.51.100.7' });
    expect(res).toEqual({ message: 'Magic link verified', emailVerified: true });
  });

  it('with the address it was sent to, the answer names the user as before', async () => {
    const { svc } = build();
    const { otp } = await mailed(svc);
    await expect(svc.verifyMagicLink('p1', otp, 'ada@example.com')).resolves.toEqual({
      message: 'Magic link verified', userId: 'u1', email: 'ada@example.com', emailVerified: true,
    });
  });

  it('a code typed into the app also ends its link', async () => {
    const { svc } = build();
    const { otp, token } = await mailed(svc);
    await svc.verifyMagicLink('p1', otp, 'ada@example.com');
    await expect(svc.confirmMagicLinkToken(token, '198.51.100.7')).rejects.toBeInstanceOf(BadRequestException);
  });

  it('the old link route takes only codes mailed in the old form', async () => {
    const { svc, store } = build();
    const { otp } = await mailed(svc);
    await expect(svc.verifyMagicLink('p1', otp, undefined, { legacyLink: true })).rejects.toBeInstanceOf(BadRequestException);
    expect(store.has(`magic_link:p1:${otp}`)).toBe(true);
    // A link mailed before the change keeps working until it expires.
    store.set('magic_link:p1:654321', JSON.stringify(OLD_CODE));
    await expect(svc.verifyMagicLink('p1', '654321', undefined, { legacyLink: true })).resolves.toEqual({
      message: 'Magic link verified', emailVerified: true,
    });
  });

  it('limits wrong codes per client IP: the eleventh is a 429 with Retry-After', async () => {
    const { svc, store } = build();
    store.set('magic_link:p1:654321', JSON.stringify(OLD_CODE));
    for (let i = 0; i < 10; i++) {
      await expect(
        svc.verifyMagicLink('p1', String(100000 + i), undefined, { clientIp: '203.0.113.5', legacyLink: true }),
      ).rejects.toBeInstanceOf(BadRequestException);
    }
    const err = await svc
      .verifyMagicLink('p1', '654321', undefined, { clientIp: '203.0.113.5', legacyLink: true })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpException);
    expect(err.getStatus()).toBe(429);
    expect(err.getResponse()).toMatchObject({ code: 'too_many_attempts', details: { retryAfterSeconds: expect.any(Number) } });
    expect(store.has('magic_link:p1:654321')).toBe(true);
    // Another client is not held back by this one (the project budget is not used up).
    await expect(svc.verifyMagicLink('p1', '654321', undefined, { clientIp: '198.51.100.7', legacyLink: true })).resolves.toMatchObject({
      emailVerified: true,
    });
  });

  it('counts wrong codes per IP on the address path too, across addresses', async () => {
    const { svc } = build();
    for (let i = 0; i < 10; i++) {
      await expect(
        svc.verifyMagicLink('p1', String(100000 + i), `user${i}@example.com`, { clientIp: '203.0.113.5' }),
      ).rejects.toBeInstanceOf(BadRequestException);
    }
    await expect(
      svc.verifyMagicLink('p1', '100099', 'user99@example.com', { clientIp: '203.0.113.5' }),
    ).rejects.toMatchObject({ status: 429 });
  });

  it('the per-project limit on bare codes now says when to retry', async () => {
    const { svc } = build();
    for (let i = 0; i < 20; i++) {
      await expect(svc.verifyMagicLink('p1', String(200000 + i), undefined, { clientIp: `203.0.113.${i}` })).rejects.toBeInstanceOf(
        BadRequestException,
      );
    }
    const err = await svc.verifyMagicLink('p1', '200099', undefined, { clientIp: '198.51.100.7' }).catch((e: unknown) => e);
    expect(err.getStatus()).toBe(429);
    expect(err.getResponse().details.retryAfterSeconds).toBeGreaterThan(0);
  });
});

describe('GET magic-link/confirm', () => {
  function res() {
    const r: any = { headers: {} as Record<string, string>, statusCode: 200 };
    r.setHeader = jest.fn((k: string, v: string) => void (r.headers[k] = v));
    r.status = jest.fn((s: number) => ((r.statusCode = s), r));
    r.type = jest.fn(() => r);
    r.send = jest.fn((body: string) => ((r.body = body), r));
    return r;
  }

  it('answers a page that names no user, kept out of caches and Referer', async () => {
    const sdkAuth = { confirmMagicLinkToken: jest.fn(async () => ({ message: 'Magic link verified', emailVerified: true })) };
    const r = res();
    await new ProjectMagicLinkController(sdkAuth as any).confirm({ ip: '198.51.100.7' } as any, 'tok', r);
    expect(sdkAuth.confirmMagicLinkToken).toHaveBeenCalledWith('tok', '198.51.100.7');
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain('Link confirmed');
    expect(r.headers['Cache-Control']).toBe('no-store');
    expect(r.headers['Referrer-Policy']).toBe('no-referrer');
  });

  it('a 429 page carries Retry-After', async () => {
    const tooMany = new HttpException({ code: 'too_many_attempts', message: 'x', details: { retryAfterSeconds: 120 } }, 429);
    const sdkAuth = { confirmMagicLinkToken: jest.fn(async () => { throw tooMany; }) };
    const r = res();
    await new ProjectMagicLinkController(sdkAuth as any).confirm({ ip: '198.51.100.7' } as any, 'tok', r);
    expect(r.statusCode).toBe(429);
    expect(r.headers['Retry-After']).toBe('120');
  });

  it('an invalid link is a 400 page', async () => {
    const sdkAuth = { confirmMagicLinkToken: jest.fn(async () => { throw new BadRequestException('no'); }) };
    const r = res();
    await new ProjectMagicLinkController(sdkAuth as any).confirm({ ip: '198.51.100.7' } as any, 'tok', r);
    expect(r.statusCode).toBe(400);
    expect(r.body).toContain('no longer valid');
  });
});
