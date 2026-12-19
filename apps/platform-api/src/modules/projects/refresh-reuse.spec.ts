import {
  REFRESH_REUSE_GRACE_SECONDS,
  RefreshPair,
  isRefreshReuseError,
  refreshWithReuseDetection,
  rotationKey,
} from './refresh-reuse';

/** #445 B: single-use refresh tokens get a grace window, and reuse after it ends the session. */
const b64url = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const R0 = `${b64url({ alg: 'HS512' })}.${b64url({ typ: 'Refresh', sid: 'sess-1' })}.sig`;
const stale = () => Object.assign(new Error('400'), { response: { status: 400, data: { error: 'invalid_grant', error_description: 'Stale token' } } });
const expired = () => Object.assign(new Error('400'), { response: { status: 400, data: { error: 'invalid_grant', error_description: 'Token is not active' } } });
const pair = (n: number): RefreshPair => ({ accessToken: `a${n}`, refreshToken: `r${n}`, expiresIn: 1800 });

function memoryStore() {
  const keys = new Map<string, string>();
  return {
    keys,
    set: jest.fn(async (key: string, value: string, _ex: string, ttl: number, nx?: string) => {
      expect(ttl).toBe(REFRESH_REUSE_GRACE_SECONDS);
      if (nx && keys.has(key)) return null;
      keys.set(key, value);
      return 'OK';
    }),
    get: jest.fn(async (key: string) => keys.get(key) ?? null),
  };
}

function deps(store: ReturnType<typeof memoryStore> | null, revokeOnReuse = true) {
  return { store, endSession: jest.fn(async () => undefined), revokeOnReuse, warn: jest.fn(), pollMs: 0 };
}

describe('refresh token reuse (#445)', () => {
  it('recognises Keycloak reuse answers only', () => {
    expect(isRefreshReuseError(stale())).toBe(true);
    expect(isRefreshReuseError({ response: { data: { error: 'invalid_grant', error_description: 'Maximum allowed refresh token reuse exceeded' } } })).toBe(true);
    expect(isRefreshReuseError(expired())).toBe(false);
    expect(isRefreshReuseError(new Error('ECONNRESET'))).toBe(false);
  });

  it('a second refresh of the same token inside the window gets the same pair, nothing ended', async () => {
    const store = memoryStore();
    const d = deps(store);
    await expect(refreshWithReuseDetection('r', R0, async () => pair(1), d)).resolves.toEqual(pair(1));
    await expect(refreshWithReuseDetection('r', R0, async () => Promise.reject(stale()), d)).resolves.toEqual(pair(1));
    expect(d.endSession).not.toHaveBeenCalled();
  });

  it('reuse of a token rotated before the window ends its session and is refused', async () => {
    const store = memoryStore();
    const d = deps(store);
    await expect(refreshWithReuseDetection('r', R0, async () => Promise.reject(stale()), d)).rejects.toThrow('400');
    expect(d.endSession).toHaveBeenCalledWith('sess-1');
  });

  it('with the switch off a reused token is only refused', async () => {
    const d = deps(memoryStore(), false);
    await expect(refreshWithReuseDetection('r', R0, async () => Promise.reject(stale()), d)).rejects.toThrow('400');
    expect(d.endSession).not.toHaveBeenCalled();
  });

  it('an expired or unknown token never ends a session', async () => {
    const d = deps(memoryStore());
    await expect(refreshWithReuseDetection('r', R0, async () => Promise.reject(expired()), d)).rejects.toThrow('400');
    expect(d.endSession).not.toHaveBeenCalled();
  });

  it('a concurrent refresh that is still running is waited for, never treated as a replay', async () => {
    const store = memoryStore();
    store.keys.set(rotationKey('r', R0), 'pending');
    const d = { ...deps(store), pollMs: 1 };
    setTimeout(() => store.keys.set(rotationKey('r', R0), JSON.stringify(pair(2))), 5);
    await expect(refreshWithReuseDetection('r', R0, async () => Promise.reject(stale()), d)).resolves.toEqual(pair(2));
    expect(d.endSession).not.toHaveBeenCalled();
  });

  it('without Redis it refuses as before and ends nothing', async () => {
    const broken = memoryStore();
    broken.set.mockRejectedValue(new Error('down'));
    for (const store of [null, broken]) {
      const d = deps(store as any);
      await expect(refreshWithReuseDetection('r', R0, async () => Promise.reject(stale()), d)).rejects.toThrow('400');
      expect(d.endSession).not.toHaveBeenCalled();
      await expect(refreshWithReuseDetection('r', R0, async () => pair(3), d)).resolves.toEqual(pair(3));
    }
  });

  it('keeps the token itself out of the key', () => {
    expect(rotationKey('r', R0)).not.toContain(R0.split('.')[1]);
  });
});
