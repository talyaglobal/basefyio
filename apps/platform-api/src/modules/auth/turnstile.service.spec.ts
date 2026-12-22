import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import { isNonPublicIp, TurnstileService } from './turnstile.service';

describe('TurnstileService', () => {
  const env = { ...process.env };
  const realFetch = global.fetch;
  afterEach(() => {
    process.env = { ...env };
    global.fetch = realFetch;
  });

  it('is off without both keys and lets everything through', async () => {
    delete process.env.TURNSTILE_SITE_KEY;
    delete process.env.TURNSTILE_SECRET_KEY;
    const s = new TurnstileService();
    expect(s.enabled).toBe(false);
    await expect(s.assertHuman(undefined)).resolves.toBeUndefined();
  });

  it('requires a token when on', async () => {
    process.env.TURNSTILE_SITE_KEY = 'site';
    process.env.TURNSTILE_SECRET_KEY = 'secret';
    await expect(new TurnstileService().assertHuman(undefined)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects a token Cloudflare refuses and accepts one it approves', async () => {
    process.env.TURNSTILE_SITE_KEY = 'site';
    process.env.TURNSTILE_SECRET_KEY = 'secret';
    global.fetch = jest.fn().mockResolvedValue({ json: async () => ({ success: false }) }) as never;
    await expect(new TurnstileService().assertHuman('bad')).rejects.toBeInstanceOf(BadRequestException);
    global.fetch = jest.fn().mockResolvedValue({ json: async () => ({ success: true }) }) as never;
    await expect(new TurnstileService().assertHuman('good', '1.2.3.4')).resolves.toBeUndefined();
  });

  it('fails open when Cloudflare is unreachable', async () => {
    process.env.TURNSTILE_SITE_KEY = 'site';
    process.env.TURNSTILE_SECRET_KEY = 'secret';
    global.fetch = jest.fn().mockRejectedValue(new Error('network')) as never;
    await expect(new TurnstileService().assertHuman('x')).resolves.toBeUndefined();
  });
  it('sign-in accepts only a token from the sign-in widget (action "login"); sign-up checks no action (#419)', async () => {
    process.env.TURNSTILE_SITE_KEY = 'site';
    process.env.TURNSTILE_SECRET_KEY = 'secret';
    global.fetch = jest.fn().mockResolvedValue({ json: async () => ({ success: true, action: '' }) }) as never;
    const err = await new TurnstileService().assertHuman('signup-token', undefined, 'sign-in').catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.getResponse()).toMatchObject({ code: 'captcha_failed' });
    await expect(new TurnstileService().assertHuman('signup-token')).resolves.toBeUndefined();
    global.fetch = jest.fn().mockResolvedValue({ json: async () => ({ success: true, action: 'login' }) }) as never;
    await expect(new TurnstileService().assertHuman('login-token', undefined, 'sign-in')).resolves.toBeUndefined();
  });

  it('repeated fail-opens raise one warning in the console alert feed; a single one does not (#419)', async () => {
    process.env.TURNSTILE_SITE_KEY = 'site';
    process.env.TURNSTILE_SECRET_KEY = 'secret';
    global.fetch = jest.fn().mockRejectedValue(new Error('network')) as never;
    const alerts = { raise: jest.fn(async () => undefined) };
    const moduleRef = { get: jest.fn(() => alerts) };
    const s = new TurnstileService(moduleRef as any);
    await expect(s.assertHuman('x', undefined, 'sign-in')).resolves.toBeUndefined();
    await expect(s.assertHuman('x', undefined, 'sign-in')).resolves.toBeUndefined();
    expect(alerts.raise).not.toHaveBeenCalled();
    await expect(s.assertHuman('x', undefined, 'sign-in')).resolves.toBeUndefined();
    expect(alerts.raise).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'turnstile_fail_open', severity: 'warning' }),
    );
    // No alerts service available (bare service): still fails open, never throws.
    const bare = new TurnstileService();
    for (let i = 0; i < 4; i++) await expect(bare.assertHuman('x')).resolves.toBeUndefined();
  });

  describe('#344: a valid token behind the cluster load balancer', () => {
    beforeEach(() => {
      process.env.TURNSTILE_SITE_KEY = 'site';
      process.env.TURNSTILE_SECRET_KEY = 'secret';
    });
    const sentBody = (fetchMock: jest.Mock) => fetchMock.mock.calls[0][1].body as URLSearchParams;

    it('never sends a private address as remoteip (it is our balancer, not the visitor)', async () => {
      const fetchMock = jest.fn().mockResolvedValue({ json: async () => ({ success: true }) });
      global.fetch = fetchMock as never;
      await new TurnstileService().assertHuman('tok', '10.0.3.7');
      expect(sentBody(fetchMock).get('remoteip')).toBeNull();
      expect(sentBody(fetchMock).get('response')).toBe('tok');
      expect(sentBody(fetchMock).get('secret')).toBe('secret');
    });

    it('sends a public visitor address', async () => {
      const fetchMock = jest.fn().mockResolvedValue({ json: async () => ({ success: true }) });
      global.fetch = fetchMock as never;
      await new TurnstileService().assertHuman('tok', '203.0.113.9');
      expect(sentBody(fetchMock).get('remoteip')).toBe('203.0.113.9');
    });

    it('classifies addresses', () => {
      for (const ip of ['10.1.2.3', '172.20.0.1', '192.168.1.1', '127.0.0.1', '100.64.0.1', '169.254.1.1', '::1', 'fd00::1', '::ffff:10.0.0.1', '', 'garbage']) {
        expect(isNonPublicIp(ip)).toBe(true);
      }
      for (const ip of ['203.0.113.9', '8.8.8.8', '172.32.0.1', '2001:db8::1', '::ffff:8.8.8.8']) {
        expect(isNonPublicIp(ip)).toBe(false);
      }
    });

    it('a spent token says so, so the page refreshes the widget', async () => {
      global.fetch = jest.fn().mockResolvedValue({ json: async () => ({ success: false, 'error-codes': ['timeout-or-duplicate'] }) }) as never;
      const err = await new TurnstileService().assertHuman('used').catch((e) => e);
      expect(err).toBeInstanceOf(BadRequestException);
      expect(err.getResponse()).toMatchObject({ code: 'captcha_expired' });
    });

    it('a wrong secret is our fault: 503, never let through, never a visitor error', async () => {
      global.fetch = jest.fn().mockResolvedValue({ json: async () => ({ success: false, 'error-codes': ['invalid-input-secret'] }) }) as never;
      const err = await new TurnstileService().assertHuman('tok').catch((e) => e);
      expect(err).toBeInstanceOf(ServiceUnavailableException);
      expect(err.getResponse()).toMatchObject({ code: 'captcha_unavailable' });
    });

    it('a forged token is still refused', async () => {
      global.fetch = jest.fn().mockResolvedValue({ json: async () => ({ success: false, 'error-codes': ['invalid-input-response'] }) }) as never;
      const err = await new TurnstileService().assertHuman('forged', '203.0.113.9').catch((e) => e);
      expect(err).toBeInstanceOf(BadRequestException);
      expect(err.getResponse()).toMatchObject({ code: 'captcha_failed' });
    });

    it('speaks of sign-in on the sign-in form and keeps the sign-up wording by default (#419)', async () => {
      global.fetch = jest.fn().mockResolvedValue({ json: async () => ({ success: false, 'error-codes': ['invalid-input-response'] }) }) as never;
      const signIn = await new TurnstileService().assertHuman('forged', undefined, 'sign-in').catch((e) => e);
      expect(signIn.getResponse()).toMatchObject({ code: 'captcha_failed', message: expect.stringContaining('press Sign in') });
      const signUp = await new TurnstileService().assertHuman('forged').catch((e) => e);
      expect(signUp.getResponse()).toMatchObject({ message: expect.stringContaining('press Sign up') });

      global.fetch = jest.fn().mockResolvedValue({ json: async () => ({ success: false, 'error-codes': ['invalid-input-secret'] }) }) as never;
      const down = await new TurnstileService().assertHuman('tok', undefined, 'sign-in').catch((e) => e);
      expect(down).toBeInstanceOf(ServiceUnavailableException);
      expect(down.getResponse().message).not.toMatch(/sign-up/i);
    });
  });

  describe('careers application form', () => {
    beforeEach(() => {
      process.env.TURNSTILE_SITE_KEY = 'site';
      process.env.TURNSTILE_SECRET_KEY = 'secret';
    });

    it('accepts only a token from the careers widget (action "careers")', async () => {
      global.fetch = jest.fn().mockResolvedValue({ json: async () => ({ success: true, action: 'login' }) }) as never;
      const err = await new TurnstileService().assertHuman('login-token', '203.0.113.9', 'careers').catch((e) => e);
      expect(err).toBeInstanceOf(BadRequestException);
      expect(err.getResponse()).toMatchObject({ code: 'captcha_failed', message: expect.stringContaining('Submit application') });
      global.fetch = jest.fn().mockResolvedValue({ json: async () => ({ success: true, action: 'careers' }) }) as never;
      await expect(new TurnstileService().assertHuman('careers-token', '203.0.113.9', 'careers')).resolves.toBeUndefined();
    });

    it('requires a token and never blames the visitor for our configuration', async () => {
      await expect(new TurnstileService().assertHuman(undefined, undefined, 'careers')).rejects.toBeInstanceOf(BadRequestException);
      global.fetch = jest.fn().mockResolvedValue({ json: async () => ({ success: false, 'error-codes': ['invalid-input-secret'] }) }) as never;
      const down = await new TurnstileService().assertHuman('tok', undefined, 'careers').catch((e) => e);
      expect(down).toBeInstanceOf(ServiceUnavailableException);
      expect(down.getResponse().message).toMatch(/answers are kept/);
    });
  });

  describe('enterprise inquiry form', () => {
    beforeEach(() => {
      process.env.TURNSTILE_SITE_KEY = 'site';
      process.env.TURNSTILE_SECRET_KEY = 'secret';
    });

    it('accepts only a token from the enterprise widget (action "enterprise")', async () => {
      global.fetch = jest.fn().mockResolvedValue({ json: async () => ({ success: true, action: 'careers' }) }) as never;
      const err = await new TurnstileService().assertHuman('careers-token', '203.0.113.9', 'enterprise').catch((e) => e);
      expect(err).toBeInstanceOf(BadRequestException);
      expect(err.getResponse()).toMatchObject({ code: 'captcha_failed', message: expect.stringContaining('Request an assessment') });
      global.fetch = jest.fn().mockResolvedValue({ json: async () => ({ success: true, action: 'enterprise' }) }) as never;
      await expect(new TurnstileService().assertHuman('ent-token', '203.0.113.9', 'enterprise')).resolves.toBeUndefined();
    });

    it('keeps the answers on a configuration failure', async () => {
      global.fetch = jest.fn().mockResolvedValue({ json: async () => ({ success: false, 'error-codes': ['invalid-input-secret'] }) }) as never;
      const down = await new TurnstileService().assertHuman('tok', undefined, 'enterprise').catch((e) => e);
      expect(down).toBeInstanceOf(ServiceUnavailableException);
      expect(down.getResponse().message).toMatch(/answers are kept/);
    });
  });
});
