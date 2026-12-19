import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * Dashboard sign-out sends the access token held before local state is cleared, so the API can
 * refuse that token at once (QA 2026-12-19: it kept working on the platform API after sign-out).
 */

const calls: string[] = [];
let stored: string | undefined = 'access-before-signout';

vi.mock('@/lib/auth', () => ({
  stopProactiveRefresh: vi.fn(() => calls.push('stopProactiveRefresh')),
  getAccessToken: vi.fn(() => {
    calls.push('getAccessToken');
    return stored;
  }),
  getRefreshToken: vi.fn(() => undefined),
  getIdToken: vi.fn(() => 'id-token'),
  clearTokens: vi.fn(() => {
    calls.push('clearTokens');
    stored = undefined;
  }),
}));
vi.mock('@/lib/query-storage', () => ({ browserStores: vi.fn(() => []), clearStoredQueryTabs: vi.fn() }));
vi.mock('js-cookie', () => ({ default: { remove: vi.fn() } }));
vi.mock('@/lib/session-end', () => ({ loginUrlWithNotice: (n: string) => `/login?notice=${n}` }));
const logout = vi.fn(async (..._args: unknown[]) => ({ message: 'Logged out' }));
vi.mock('@/lib/api', () => ({ api: { auth: { logout: (...a: unknown[]) => logout(...a) } } }));

describe('endThisSession', () => {
  it('reads the access token before clearing it and sends it with the sign-out', async () => {
    const { endThisSession } = await import('../sign-out');
    endThisSession();
    expect(calls.indexOf('stopProactiveRefresh')).toBe(0);
    expect(calls.indexOf('getAccessToken')).toBeLessThan(calls.indexOf('clearTokens'));
    expect(logout).toHaveBeenCalledWith(undefined, undefined, 'id-token', 'access-before-signout');
  });
});

describe('api.auth.logout', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('sends the given access token as the bearer, with keepalive', async () => {
    const { api } = await vi.importActual<typeof import('../api')>('../api');
    const fn = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ message: 'Logged out' }));
    vi.stubGlobal('fetch', fn);
    await api.auth.logout(undefined, undefined, undefined, 'tok-1');
    const [url, init] = fn.mock.calls[0];
    expect(url).toBe('/api/proxy/auth/logout');
    expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer tok-1');
    expect(init?.keepalive).toBe(true);
  });
});
