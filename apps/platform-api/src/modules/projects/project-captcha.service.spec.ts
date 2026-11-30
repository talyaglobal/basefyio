import { BadRequestException } from '@nestjs/common';
import { CaptchaError, ProjectCaptchaService } from './project-captcha.service';
import { ProjectAuthConfigService } from './project-auth-config.service';
import { ProjectSdkAuthController } from './project-sdk-auth.controller';
import { SupabaseAuthCompatController } from './supabase-auth-compat.controller';
import { GoTrueError } from './supabase-auth-compat.filter';

const ON = { captchaEnabled: true, captchaProvider: 'turnstile', captchaSecretKey: 'sk-live', captchaSiteKey: '0xSITE' };

function serviceWith(cfg: Record<string, any>) {
  return new ProjectCaptchaService({ getRaw: jest.fn().mockResolvedValue(cfg) } as any);
}

describe('ProjectCaptchaService', () => {
  let fetchSpy: jest.SpyInstance;
  const answer = (json: unknown) => fetchSpy.mockResolvedValue(new Response(JSON.stringify(json), { status: 200 }));

  beforeEach(() => {
    fetchSpy = jest.spyOn(global, 'fetch');
  });
  afterEach(() => fetchSpy.mockRestore());

  it('is off by default: no token needed and no network call', async () => {
    await expect(serviceWith({ captchaEnabled: false }).assertHuman('p', undefined)).resolves.toBeUndefined();
    await expect(serviceWith({}).assertHuman('p', undefined)).resolves.toBeUndefined();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects a missing token without calling the provider', async () => {
    await expect(serviceWith(ON).assertHuman('p', undefined)).rejects.toThrow(/captchaToken is required/);
    await expect(serviceWith(ON).assertHuman('p', '  ')).rejects.toBeInstanceOf(CaptchaError);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('accepts a token Turnstile verifies, sending secret, token and remote IP', async () => {
    answer({ success: true });
    await expect(serviceWith(ON).assertHuman('p', 'tok', '1.2.3.4')).resolves.toBeUndefined();
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe('https://challenges.cloudflare.com/turnstile/v0/siteverify');
    const body = new URLSearchParams(String(init.body));
    expect(Object.fromEntries(body)).toEqual({ secret: 'sk-live', response: 'tok', remoteip: '1.2.3.4' });
    expect(init.signal).toBeDefined();
  });

  it('uses hCaptcha siteverify with the site key for hcaptcha projects', async () => {
    answer({ success: true });
    await serviceWith({ ...ON, captchaProvider: 'hcaptcha' }).assertHuman('p', 'tok');
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe('https://api.hcaptcha.com/siteverify');
    expect(new URLSearchParams(String(init.body)).get('sitekey')).toBe('0xSITE');
  });

  it('rejects a token the provider refuses', async () => {
    answer({ success: false, 'error-codes': ['invalid-input-response'] });
    const err = await serviceWith(ON).assertHuman('p', 'tok').catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.getStatus()).toBe(400);
    expect(err.message).toMatch(/verification failed/);
  });

  it('fails closed when the provider cannot be reached', async () => {
    fetchSpy.mockRejectedValue(new Error('The operation was aborted due to timeout'));
    await expect(serviceWith(ON).assertHuman('p', 'tok')).rejects.toThrow(/unavailable/);
  });

  it('refuses when enabled without a secret rather than skipping the check', async () => {
    await expect(serviceWith({ ...ON, captchaSecretKey: null }).assertHuman('p', 'tok')).rejects.toBeInstanceOf(CaptchaError);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('ProjectAuthConfigService CAPTCHA settings', () => {
  const OLD_KEY = process.env.DB_CRED_ENC_KEY;
  beforeAll(() => {
    process.env.DB_CRED_ENC_KEY = 'a'.repeat(64);
  });
  afterAll(() => {
    process.env.DB_CRED_ENC_KEY = OLD_KEY;
  });

  function svc(row: Record<string, any> = {}) {
    let stored: Record<string, any> = { ...row };
    const prisma: any = {
      projectAuthConfig: {
        findUnique: jest.fn(async () => stored),
        update: jest.fn(async ({ data }) => (stored = { ...stored, ...data })),
      },
    };
    return { service: new ProjectAuthConfigService(prisma, { append: jest.fn() } as any), prisma, row: () => stored };
  }

  it('is off by default and never returns the secret, only whether it is set', async () => {
    const { service } = svc({ captchaSecretKey: 'enc:v1:whatever' });
    const cfg = await service.getOrCreate('p');
    expect(cfg.captchaEnabled).toBe(false);
    expect(cfg.captchaSecretKeySet).toBe(true);
    expect(JSON.stringify(cfg)).not.toContain('enc:v1');
    expect('captchaSecretKey' in cfg).toBe(false);
  });

  it('encrypts a new secret and returns the site key', async () => {
    const { service, row } = svc();
    const out = await service.update('p', { captchaEnabled: true, captchaProvider: 'turnstile', captchaSiteKey: '0xSITE', captchaSecretKey: 'sk-1' });
    expect(row().captchaSecretKey).toMatch(/^enc:v1:/);
    expect(out).toMatchObject({ captchaEnabled: true, captchaProvider: 'turnstile', captchaSiteKey: '0xSITE', captchaSecretKeySet: true });
    expect(JSON.stringify(out)).not.toContain('sk-1');
  });

  it('keeps the stored secret when the field is empty', async () => {
    const { service, row } = svc({ captchaProvider: 'turnstile', captchaSecretKey: 'enc:v1:kept' });
    await service.update('p', { captchaEnabled: true, captchaSecretKey: '' });
    expect(row().captchaSecretKey).toBe('enc:v1:kept');
  });

  it('refuses to turn on without a provider and a secret, and rejects unknown providers', async () => {
    await expect(svc().service.update('p', { captchaEnabled: true, captchaProvider: 'turnstile' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc().service.update('p', { captchaProvider: 'recaptcha' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc().service.update('p', { captchaEnabled: 'yes' })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('removing the secret turns the check off', async () => {
    const { service, row } = svc({ captchaEnabled: true, captchaProvider: 'turnstile', captchaSecretKey: 'enc:v1:x' });
    await service.update('p', { captchaSecretKey: null });
    expect(row()).toMatchObject({ captchaEnabled: false, captchaSecretKey: null });
  });
});

describe('protected routes reject without a token when the project enabled CAPTCHA', () => {
  const req: any = { apiKeyPayload: { projectId: 'p1' }, ip: '9.9.9.9', socket: {} };
  const sdkAuth: any = {
    signup: jest.fn(), signin: jest.fn(), resendEmailVerification: jest.fn(),
    forgotPassword: jest.fn(), sendMagicLink: jest.fn(),
  };
  const anonymous: any = { signInAnonymously: jest.fn() };
  const gotrue: any = { signInWithPassword: jest.fn(), signup: jest.fn(), recover: jest.fn(), sendOtp: jest.fn(), resend: jest.fn() };
  let fetchSpy: jest.SpyInstance;
  beforeEach(() => {
    jest.clearAllMocks();
    fetchSpy = jest.spyOn(global, 'fetch');
  });
  afterEach(() => fetchSpy.mockRestore());

  const captcha = serviceWith(ON);
  const sdk = new ProjectSdkAuthController(sdkAuth, anonymous, {} as any, captcha);
  const compat = new SupabaseAuthCompatController(gotrue, captcha);
  const creds = { email: 'a@b.co', password: 'secret pass' };

  const sdkRoutes: Array<[string, () => Promise<unknown>, () => jest.Mock]> = [
    ['signup', () => sdk.signup(req, { ...creds }), () => sdkAuth.signup],
    ['signin', () => sdk.signin(req, { ...creds }), () => sdkAuth.signin],
    ['verify-email/resend', () => sdk.resendVerification(req, { email: 'a@b.co' }), () => sdkAuth.resendEmailVerification],
    ['forgot-password', () => sdk.forgotPassword(req, { email: 'a@b.co' }), () => sdkAuth.forgotPassword],
    ['magic-link', () => sdk.sendMagicLink(req, { email: 'a@b.co' }), () => sdkAuth.sendMagicLink],
    ['signin/anonymous', () => sdk.signInAnonymously(req, {}), () => anonymous.signInAnonymously],
  ];
  it.each(sdkRoutes)('SDK %s: 400 and the service is not reached', async (_name, call, target) => {
    await expect(call()).rejects.toBeInstanceOf(CaptchaError);
    expect(target()).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('SDK signup passes a verified request through without the token in the user data', async () => {
    fetchSpy.mockResolvedValue(new Response(JSON.stringify({ success: true })));
    await sdk.signup(req, { ...creds, captchaToken: 'tok' });
    expect(sdkAuth.signup).toHaveBeenCalledWith('p1', creds, '9.9.9.9');
  });

  const compatRoutes: Array<[string, () => Promise<unknown>, () => jest.Mock]> = [
    ['token?grant_type=password', () => compat.token(req, 'password', { ...creds }), () => gotrue.signInWithPassword],
    ['signup', () => compat.signup(req, { ...creds }), () => gotrue.signup],
    ['recover', () => compat.recover(req, { email: 'a@b.co' }), () => gotrue.recover],
    ['otp', () => compat.otp(req, { email: 'a@b.co' }), () => gotrue.sendOtp],
    ['resend', () => compat.resend(req, { type: 'signup', email: 'a@b.co' }), () => gotrue.resend],
  ];
  it.each(compatRoutes)('GoTrue %s: 400 captcha_failed', async (_name, call, target) => {
    const err: any = await call().catch((e) => e);
    expect(err).toBeInstanceOf(GoTrueError);
    expect(err.code).toBe('captcha_failed');
    expect(err.getStatus()).toBe(400);
    expect(target()).not.toHaveBeenCalled();
  });

  it('GoTrue reads gotrue_meta_security.captcha_token', async () => {
    fetchSpy.mockResolvedValue(new Response(JSON.stringify({ success: true })));
    await compat.token(req, 'password', { ...creds, gotrue_meta_security: { captcha_token: 'tok' } });
    expect(gotrue.signInWithPassword).toHaveBeenCalled();
    expect(new URLSearchParams(String(fetchSpy.mock.calls[0][1].body)).get('response')).toBe('tok');
  });

  it('refresh is not gated', async () => {
    gotrue.refresh = jest.fn();
    await compat.token(req, 'refresh_token', { refresh_token: 'r' });
    expect(gotrue.refresh).toHaveBeenCalled();
  });
});
