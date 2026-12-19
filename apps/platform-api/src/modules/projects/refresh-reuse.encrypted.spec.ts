import { randomBytes } from 'crypto';
import { REFRESH_REUSE_GRACE_MS, RefreshPair, refreshWithReuseDetection, rotationKey } from './refresh-reuse';

/**
 * Security tick 2026-12-19 (L2): the pair a refresh produced sat in Redis in clear text for the
 * grace window. It is now sealed with the key that protects every other secret parked in Redis
 * (DB_CRED_ENC_KEY, field-crypto, as the MFA challenge tokens are), and still shared with a
 * concurrent refresh of the same token.
 */
process.env.DB_CRED_ENC_KEY = randomBytes(32).toString('base64');

const R0 = 'refresh-token-0';
const pair: RefreshPair = { accessToken: 'access-secret-1', refreshToken: 'refresh-secret-1', expiresIn: 1800 };

function store() {
  const keys = new Map<string, string>();
  return {
    keys,
    set: jest.fn(async (key: string, value: string, _px: string, _ttl: number, nx?: string) => {
      if (nx && keys.has(key)) return null;
      keys.set(key, value);
      return 'OK';
    }),
    get: jest.fn(async (key: string) => keys.get(key) ?? null),
    del: jest.fn(async (key: string) => keys.delete(key)),
  };
}

const deps = (s: ReturnType<typeof store>) => ({ store: s, endSession: jest.fn(), revokeOnReuse: true, warn: jest.fn(), pollMs: 0, pollRounds: 2 });

describe('refresh reuse cache at rest (L2)', () => {
  it('never writes the new tokens to Redis in clear text', async () => {
    const s = store();
    await refreshWithReuseDetection('realm', R0, async () => pair, deps(s));
    const cached = s.keys.get(rotationKey('realm', R0))!;
    expect(s.set).toHaveBeenLastCalledWith(rotationKey('realm', R0), cached, 'PX', REFRESH_REUSE_GRACE_MS);
    expect(cached).not.toContain('access-secret-1');
    expect(cached).not.toContain('refresh-secret-1');
  });

  it('a concurrent refresh of the same token still gets the same pair', async () => {
    const s = store();
    const call = jest.fn(async () => pair);
    await refreshWithReuseDetection('realm', R0, call, deps(s));
    await expect(refreshWithReuseDetection('realm', R0, call, deps(s))).resolves.toEqual(pair);
    expect(call).toHaveBeenCalledTimes(1);
  });
});
