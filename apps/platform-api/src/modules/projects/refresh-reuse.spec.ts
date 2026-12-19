import {
  REFRESH_IN_FLIGHT_MS,
  REFRESH_REUSE_GRACE_MS,
  RefreshInFlightError,
  RefreshPair,
  isRefreshReuseError,
  refreshWithReuseDetection,
  rotationKey,
} from './refresh-reuse';

/**
 * #445 B / #543: concurrent refreshes of one single-use token share one Keycloak call, and a
 * replay after that ends the session.
 */
const b64url = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
const R0 = `${b64url({ alg: 'HS512' })}.${b64url({ typ: 'Refresh', sid: 'sess-1' })}.sig`;
const stale = () => Object.assign(new Error('400'), { response: { status: 400, data: { error: 'invalid_grant', error_description: 'Stale token' } } });
const expired = () => Object.assign(new Error('400'), { response: { status: 400, data: { error: 'invalid_grant', error_description: 'Token is not active' } } });
const pair = (n: number): RefreshPair => ({ accessToken: `a${n}`, refreshToken: `r${n}`, expiresIn: 1800 });

/** Redis with real expiry against a fake clock. */
function memoryStore() {
  let now = 0;
  const keys = new Map<string, { v: string; until: number }>();
  const live = (k: string) => {
    const e = keys.get(k);
    if (e && e.until <= now) keys.delete(k);
    return keys.get(k);
  };
  return {
    keys,
    advance: (ms: number) => (now += ms),
    put: (k: string, v: string, ttl = REFRESH_IN_FLIGHT_MS) => keys.set(k, { v, until: now + ttl }),
    set: jest.fn(async (key: string, value: string, px: string, ttl: number, nx?: string) => {
      expect(px).toBe('PX');
      if (nx && live(key)) return null;
      keys.set(key, { v: value, until: now + ttl });
      return 'OK';
    }),
    get: jest.fn(async (key: string) => live(key)?.v ?? null),
    del: jest.fn(async (key: string) => keys.delete(key)),
  };
}

function deps(store: ReturnType<typeof memoryStore> | null, revokeOnReuse = true) {
  return { store, endSession: jest.fn(async () => undefined), revokeOnReuse, warn: jest.fn(), pollMs: 0, pollRounds: 2 };
}

/**
 * Keycloak with single-use refresh tokens: a second use is refused AND detaches the client
 * session, so the token the first use returned is dead too.
 */
function keycloak() {
  const used = new Set<string>();
  const dead = new Set<string>();
  let n = 0;
  const refresh = jest.fn(async (token: string): Promise<RefreshPair> => {
    if (dead.has(token)) throw expired();
    if (used.has(token)) {
      for (const t of used) dead.add(t);
      for (let i = 1; i <= n; i++) dead.add(`r${i}`);
      throw stale();
    }
    used.add(token);
    return pair(++n);
  });
  return { refresh };
}

describe('refresh token reuse (#445, #543)', () => {
  it('recognises Keycloak reuse answers only', () => {
    expect(isRefreshReuseError(stale())).toBe(true);
    expect(isRefreshReuseError({ response: { data: { error: 'invalid_grant', error_description: 'Maximum allowed refresh token reuse exceeded' } } })).toBe(true);
    expect(isRefreshReuseError(expired())).toBe(false);
    expect(isRefreshReuseError(new Error('ECONNRESET'))).toBe(false);
  });

  it('a concurrent repeat gets the same pair without asking Keycloak, and the new token keeps working (#543)', async () => {
    const store = memoryStore();
    const kc = keycloak();
    const d = deps(store);
    const run = (t: string) => refreshWithReuseDetection('r', t, () => kc.refresh(t), d);
    await expect(run(R0)).resolves.toEqual(pair(1));
    store.advance(REFRESH_REUSE_GRACE_MS - 500);
    await expect(run(R0)).resolves.toEqual(pair(1));
    expect(kc.refresh).toHaveBeenCalledTimes(1);
    // Before #543 the repeat reached Keycloak, which detached the session: r1 was refused.
    await expect(run('r1')).resolves.toEqual(pair(2));
    expect(d.endSession).not.toHaveBeenCalled();
  });

  it('a replay seconds later is refused and ends the whole session (#543)', async () => {
    const store = memoryStore();
    const kc = keycloak();
    const d = deps(store);
    const run = (t: string) => refreshWithReuseDetection('r', t, () => kc.refresh(t), d);
    await expect(run(R0)).resolves.toEqual(pair(1));
    store.advance(3000);
    await expect(run(R0)).rejects.toThrow('400');
    expect(d.endSession).toHaveBeenCalledWith('sess-1');
    await expect(run('r1')).rejects.toThrow('400');
  });

  it('with the switch off a reused token is only refused', async () => {
    const d = deps(memoryStore(), false);
    await expect(refreshWithReuseDetection('r', R0, async () => Promise.reject(stale()), d)).rejects.toThrow('400');
    expect(d.endSession).not.toHaveBeenCalled();
  });

  it('an expired or unknown token never ends a session, and lets go of its claim', async () => {
    const store = memoryStore();
    const d = deps(store);
    await expect(refreshWithReuseDetection('r', R0, async () => Promise.reject(expired()), d)).rejects.toThrow('400');
    expect(d.endSession).not.toHaveBeenCalled();
    expect(store.keys.has(rotationKey('r', R0))).toBe(false);
  });

  it('a concurrent refresh that is still running is waited for, never sent to Keycloak', async () => {
    const store = memoryStore();
    store.put(rotationKey('r', R0), 'pending');
    const d = { ...deps(store), pollMs: 1, pollRounds: 50 };
    setTimeout(() => store.put(rotationKey('r', R0), JSON.stringify(pair(2)), REFRESH_REUSE_GRACE_MS), 5);
    const call = jest.fn(async () => Promise.reject(stale()));
    await expect(refreshWithReuseDetection('r', R0, call, d)).resolves.toEqual(pair(2));
    expect(call).not.toHaveBeenCalled();
    expect(d.endSession).not.toHaveBeenCalled();
  });

  it('a refresh still running after the wait is a transient refusal, not a sign-out', async () => {
    const store = memoryStore();
    store.put(rotationKey('r', R0), 'pending');
    const d = { ...deps(store), pollMs: 1, pollRounds: 2 };
    const call = jest.fn(async () => pair(9));
    await expect(refreshWithReuseDetection('r', R0, call, d)).rejects.toBeInstanceOf(RefreshInFlightError);
    expect(call).not.toHaveBeenCalled();
    expect(d.endSession).not.toHaveBeenCalled();
  });

  it('a concurrent call whose first attempt failed tries Keycloak itself', async () => {
    const store = memoryStore();
    const d = deps(store);
    await expect(refreshWithReuseDetection('r', R0, async () => Promise.reject(new Error('ECONNRESET')), d)).rejects.toThrow('ECONNRESET');
    await expect(refreshWithReuseDetection('r', R0, async () => pair(4), d)).resolves.toEqual(pair(4));
  });

  it('without Redis it asks Keycloak as before and ends nothing', async () => {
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
