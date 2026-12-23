jest.mock('../projects/projects.service', () => ({ ProjectsService: class {} }));

import { AuthController } from './auth.controller';

// The OAuth callback hands the access and refresh tokens to the browser in the
// URL fragment. Wherever it redirects is where the tokens go, so the target
// must always be on the platform's own app (or admin) origin.
describe('AuthController.oauthCallback — tokens never leave the app origin', () => {
  const APP = 'https://app.basefyio.com';
  const ADMIN = 'https://admin.basefyio.com';
  const env = { ...process.env };

  beforeEach(() => {
    process.env.APP_URL = APP;
    process.env.ADMIN_URL = ADMIN;
  });
  afterAll(() => {
    process.env = env;
  });

  async function locationFor(redirectTo: unknown): Promise<URL> {
    const authService = {
      handleOAuthCallback: jest.fn(async () => ({
        accessToken: 'ACCESS',
        refreshToken: 'REFRESH',
        expiresIn: 300,
        tokenType: 'Bearer',
        redirectTo,
      })),
    };
    const controller = new AuthController(authService as any, {} as any, {} as any, {} as any, {} as any);
    const res = { redirect: jest.fn() };
    await controller.oauthCallback(res as any, 'code', 'state', undefined as any, undefined as any);
    expect(res.redirect).toHaveBeenCalledTimes(1);
    return new URL(res.redirect.mock.calls[0][0]);
  }

  it.each([
    '@evil.com',
    ':@evil.com',
    'user:pass@evil.com',
    '.evil.com',
    '//evil.com',
    '///evil.com',
    '/\\evil.com',
    '\\\\evil.com',
    '\\/evil.com',
    'https:evil.com',
    'https:/evil.com',
    'https://evil.com/login',
    'http://app.basefyio.com.evil.com/',
    'https://app.basefyio.com@evil.com/',
    'https://app.basefyio.com:443@evil.com/',
    'https://user@app.basefyio.com/login',
    'javascript:alert(1)',
    'data:text/html,x',
    '%2f%2fevil.com',
    '/%2f%2fevil.com',
    '/%2F%2Fevil.com',
    '/%5cevil.com',
    '/%5Cevil.com',
    '%40evil.com',
    '/\t/evil.com',
    '/\n/evil.com',
    '/\r/evil.com',
    '\t//evil.com',
    ' //evil.com',
    '/\u0000/evil.com',
    'evil.com',
    '',
    null,
    undefined,
    42,
    { toString: () => '@evil.com' },
  ])('keeps the tokens on the app origin for %j', async (redirectTo) => {
    const loc = await locationFor(redirectTo);
    expect(loc.origin).toBe(APP);
    expect(loc.username).toBe('');
    expect(loc.password).toBe('');
    expect(loc.pathname).not.toMatch(/^\/\//);
    expect(loc.hash).toContain('access_token=ACCESS');
  });

  it.each([
    ['/login', `${APP}/login`],
    ['/dashboard', `${APP}/dashboard`],
    ['/login?next=%2Fdashboard%2Faccount%3Fmfa%3Denrolled', `${APP}/login?next=%2Fdashboard%2Faccount%3Fmfa%3Denrolled`],
    [`${APP}/login`, `${APP}/login`],
    [`${APP}/signup`, `${APP}/signup`],
    [`${ADMIN}/login`, `${ADMIN}/login`],
  ])('keeps the legitimate target %j', async (redirectTo, expected) => {
    const loc = await locationFor(redirectTo);
    expect(`${loc.origin}${loc.pathname}${loc.search}`).toBe(expected);
    expect(loc.hash).toContain('access_token=ACCESS');
    expect(loc.hash).toContain('refresh_token=REFRESH');
  });
});

describe("AuthController.oauthCallback — a phone's sign-in", () => {
  const state = `mobile-${'a'.repeat(32)}`;
  async function callback(args: [string?, string?], as = state, enabled = true) {
    const authService = { handleOAuthCallback: jest.fn(async () => ({ accessToken: 'ACCESS', refreshToken: 'REFRESH', redirectTo: '/login' })) };
    const mobile = { enabled, finishRoundTrip: jest.fn(async () => 'https://app.example/mobile-callback?code=c') };
    const controller = new AuthController(authService as any, {} as any, {} as any, {} as any, {} as any, mobile as any);
    const res = { redirect: jest.fn() };
    await controller.oauthCallback(res as any, args[0] as any, as, args[1] as any, undefined as any);
    return { authService, mobile, to: String(res.redirect.mock.calls[0][0]) };
  }

  it('ends at the mobile callback, and never signs the browser in', async () => {
    const { authService, mobile, to } = await callback(['kc-code']);
    expect(mobile.finishRoundTrip).toHaveBeenCalledWith(state, 'kc-code');
    expect(authService.handleOAuthCallback).not.toHaveBeenCalled();
    expect(to).toBe('https://app.example/mobile-callback?code=c');
  });

  it('an error of the provider is no code, even when one is sent along', async () => {
    const { mobile } = await callback(['kc-code', 'access_denied']);
    expect(mobile.finishRoundTrip).toHaveBeenCalledWith(state, undefined);
  });

  it('mobile API switched off: the state is treated like any other', async () => {
    const { authService, mobile, to } = await callback(['kc-code'], state, false);
    expect(mobile.finishRoundTrip).not.toHaveBeenCalled();
    expect(authService.handleOAuthCallback).toHaveBeenCalledWith('kc-code', state);
    expect(to).toContain('/login#access_token=ACCESS');
  });

  it.each(['mobile-x', 'a'.repeat(32), `mobile-${'A'.repeat(32)}`])('state %s is not one of its own', async (other) => {
    const { mobile } = await callback(['kc-code'], other);
    expect(mobile.finishRoundTrip).not.toHaveBeenCalled();
  });
});
