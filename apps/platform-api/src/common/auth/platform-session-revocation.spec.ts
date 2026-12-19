import {
  PLATFORM_REVOCATION_FALLBACK_TTL_SECONDS,
  isPlatformTokenRevoked,
  platformRevocationTtlSeconds,
  recordEndedPlatformSessions,
} from './platform-session-revocation';

/** One Redis shared by every API pod. */
function memoryRedis() {
  const data = new Map<string, string>();
  const ttls = new Map<string, number>();
  const store = {
    get: jest.fn(async (k: string) => data.get(k) ?? null),
    set: jest.fn(async (k: string, v: string, ttl: number) => {
      data.set(k, v);
      ttls.set(k, ttl);
    }),
  };
  return { store, data, ttls };
}

describe('platform session revocation records (SEC-61)', () => {
  it('TTL: the longest lifetime plus the margin; a fallback when none is known', () => {
    expect(platformRevocationTtlSeconds([1800])).toBe(2100);
    expect(platformRevocationTtlSeconds([1800, 3600, undefined, 0])).toBe(3900);
    expect(platformRevocationTtlSeconds([])).toBe(PLATFORM_REVOCATION_FALLBACK_TTL_SECONDS);
    expect(platformRevocationTtlSeconds([NaN, -5, null])).toBe(PLATFORM_REVOCATION_FALLBACK_TTL_SECONDS);
  });

  it('every token of an ended session is refused; another session of the same user is not', async () => {
    const { store, ttls } = memoryRedis();
    await recordEndedPlatformSessions(store, ['ended', 'ended', ''], 2100);
    expect(ttls.get('bf:revoked:platform:sid:ended')).toBe(2100);
    expect(store.set).toHaveBeenCalledTimes(1);
    expect(await isPlatformTokenRevoked(store, { sub: 'u', sid: 'ended', iat: 100 })).toBe(true);
    expect(await isPlatformTokenRevoked(store, { sub: 'u', session_state: 'ended', iat: 100 })).toBe(true);
    expect(await isPlatformTokenRevoked(store, { sub: 'u', sid: 'kept', iat: 100 })).toBe(false);
  });

  it('a sign-in right after "every session ended", in the same second, is accepted (decided by sid)', async () => {
    const { store } = memoryRedis();
    await recordEndedPlatformSessions(store, ['old'], 2100, { sub: 'u', nowSeconds: 1000 });
    expect(await isPlatformTokenRevoked(store, { sub: 'u', sid: 'old', iat: 999 })).toBe(true);
    expect(await isPlatformTokenRevoked(store, { sub: 'u', sid: 'new', iat: 1000 })).toBe(false);
    expect(await isPlatformTokenRevoked(store, { sub: 'u', sid: 'new', iat: 999 })).toBe(false);
  });

  it('a token without a session id: refused when issued in an earlier second, accepted from that second on', async () => {
    const { store } = memoryRedis();
    await recordEndedPlatformSessions(store, [], 2100, { sub: 'u', nowSeconds: 1000 });
    expect(await isPlatformTokenRevoked(store, { sub: 'u', iat: 999 })).toBe(true);
    expect(await isPlatformTokenRevoked(store, { sub: 'u', iat: 1000 })).toBe(false);
    expect(await isPlatformTokenRevoked(store, { sub: 'u' })).toBe(true);
    expect(await isPlatformTokenRevoked(store, { sub: 'other', iat: 1 })).toBe(false);
  });

  it('reads exactly one key per token', async () => {
    const { store } = memoryRedis();
    await isPlatformTokenRevoked(store, { sub: 'u', sid: 's', iat: 1 });
    await isPlatformTokenRevoked(store, { sub: 'u', iat: 1 });
    await isPlatformTokenRevoked(store, {});
    expect(store.get).toHaveBeenCalledTimes(2);
  });
});
