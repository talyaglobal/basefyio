import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthClient } from './auth';
import { QueryBuilder } from './database';
import { BasefyioClient } from '../BasefyioClient';
import type { SessionStorageAdapter } from '../lib/types';

/**
 * #329: sessions survive a reload when asked to, rpc() answers { data, error },
 * and a select can embed a related table.
 */

function memoryStore(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  const store: SessionStorageAdapter & { map: Map<string, string> } = {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
  };
  return store;
}

function fakeHttp(responses: Record<string, unknown>) {
  const json = vi.fn(async (path: string) => {
    if (!(path in responses)) throw { message: `no stub for ${path}`, status: 404 };
    const v = responses[path];
    if (v && typeof v === 'object' && 'throws' in (v as Record<string, unknown>)) throw (v as { throws: unknown }).throws;
    return v;
  });
  return { json } as never as { json: ReturnType<typeof vi.fn> };
}

const TOKENS = { accessToken: 'a1', refreshToken: 'r1', expiresIn: 1800, tokenType: 'Bearer' };
const KEY = 'basefyio.auth.p1';

describe('session persistence', () => {
  afterEach(() => vi.useRealTimers());

  it('keeps nothing when persistence is not asked for (the old behaviour)', async () => {
    const http = fakeHttp({ '/rest/v1/auth/signin': TOKENS, '/rest/v1/auth/me': { sub: 'u1' } });
    const auth = new AuthClient(http as never, false);
    await auth.signIn({ email: 'a@b.c', password: 'x' });
    expect(await auth.initialize()).toBeNull();
  });

  it('writes the session on sign-in and removes it on sign-out', async () => {
    const store = memoryStore();
    const http = fakeHttp({ '/rest/v1/auth/signin': TOKENS, '/rest/v1/auth/me': { sub: 'u1' }, '/rest/v1/auth/signout': {} });
    const auth = new AuthClient(http as never, false, { storage: store, key: KEY });
    await auth.signIn({ email: 'a@b.c', password: 'x' });
    const saved = JSON.parse(store.map.get(KEY)!);
    expect(saved).toMatchObject({ accessToken: 'a1', refreshToken: 'r1' });
    expect(saved.expiresAt).toBeGreaterThan(Date.now());
    await auth.signOut();
    expect(store.map.has(KEY)).toBe(false);
  });

  it('reads a synchronous store back at construction, so the first request is signed in', () => {
    const store = memoryStore({
      [KEY]: JSON.stringify({ accessToken: 'a2', refreshToken: 'r2', expiresAt: Date.now() + 600_000 }),
    });
    const auth = new AuthClient(fakeHttp({}) as never, false, { storage: store, key: KEY });
    expect(auth.getAccessToken()).toBe('a2');
  });

  it('waits for an async (cookie) store through initialize()', async () => {
    const value = JSON.stringify({ accessToken: 'a3', refreshToken: 'r3', expiresAt: Date.now() + 600_000 });
    const store: SessionStorageAdapter = {
      getItem: async () => value,
      setItem: async () => undefined,
      removeItem: async () => undefined,
    };
    const auth = new AuthClient(fakeHttp({}) as never, false, { storage: store, key: KEY });
    const session = await auth.initialize();
    expect(session?.accessToken).toBe('a3');
    expect(auth.getAccessToken()).toBe('a3');
  });

  it('refreshes a stored session whose access token has expired', async () => {
    const store = memoryStore({
      [KEY]: JSON.stringify({ accessToken: 'old', refreshToken: 'r4', expiresAt: Date.now() - 1000 }),
    });
    const http = fakeHttp({
      '/rest/v1/auth/refresh': { ...TOKENS, accessToken: 'fresh' },
      '/rest/v1/auth/me': { sub: 'u1' },
    });
    const auth = new AuthClient(http as never, false, { storage: store, key: KEY });
    await auth.initialize();
    await vi.waitFor(() => expect(auth.getAccessToken()).toBe('fresh'));
    expect(JSON.parse(store.map.get(KEY)!).accessToken).toBe('fresh');
  });

  it('drops a stored session the server refuses to refresh', async () => {
    const store = memoryStore({
      [KEY]: JSON.stringify({ accessToken: 'old', refreshToken: 'bad', expiresAt: Date.now() - 1000 }),
    });
    const http = fakeHttp({ '/rest/v1/auth/refresh': { throws: { message: 'invalid', status: 400 } } });
    const auth = new AuthClient(http as never, false, { storage: store, key: KEY });
    await vi.waitFor(() => expect(store.map.has(KEY)).toBe(false));
    expect(auth.getSession()).toBeNull();
  });

  it('ignores garbage in the store', () => {
    const store = memoryStore({ [KEY]: '{not json' });
    const auth = new AuthClient(fakeHttp({}) as never, false, { storage: store, key: KEY });
    expect(auth.getSession()).toBeNull();
  });

  it('createClient uses localStorage by default with persistSession, keyed by project', () => {
    const store = memoryStore({
      [KEY]: JSON.stringify({ accessToken: 'ls', refreshToken: 'r', expiresAt: Date.now() + 600_000 }),
    });
    vi.stubGlobal('localStorage', store);
    try {
      const bf = new BasefyioClient({ projectId: 'p1', apiKey: 'k', auth: { persistSession: true }, autoRefreshToken: false });
      expect(bf.auth.getAccessToken()).toBe('ls');
      const plain = new BasefyioClient({ projectId: 'p1', apiKey: 'k', autoRefreshToken: false });
      expect(plain.auth.getAccessToken()).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('rpc result shape', () => {
  function client(json: (path: string) => Promise<unknown>) {
    const bf = new BasefyioClient({ projectId: 'p1', apiKey: 'k', autoRefreshToken: false });
    (bf as any).http.json = vi.fn(json);
    return bf;
  }

  it('answers { data, error } and never throws with throwOnError: false', async () => {
    const ok = client(async () => [{ total: 3 }]);
    expect(await ok.rpc('cart_total', {}, { throwOnError: false })).toEqual({ data: [{ total: 3 }], error: null });
    const bad = client(async () => {
      throw { message: 'Function "x" not found', status: 400 };
    });
    expect(await bad.rpc('x', {}, { throwOnError: false })).toEqual({
      data: null,
      error: { message: 'Function "x" not found', status: 400 },
    });
  });

  it('keeps returning the rows by default, which also carry data and error', async () => {
    const bf = client(async () => [{ total: 3 }]);
    const rows = await bf.rpc('cart_total');
    expect(rows).toEqual([{ total: 3 }]);
    const { data, error } = rows;
    expect(data).toEqual([{ total: 3 }]);
    expect(error).toBeNull();
    expect(JSON.stringify(rows)).toBe('[{"total":3}]');
  });
});

describe('embedded selects', () => {
  const builder = (json = vi.fn(async () => ({ data: [{ id: 1, company: { name: 'Acme' } }], count: null }))) => ({
    json,
    qb: new QueryBuilder({ json } as never, 'p1', 'people'),
  });

  it('renders filters, order and paging in the REST grammar', () => {
    const { qb } = builder();
    const path = qb
      .select('*, company:companies(name)')
      .eq('active', true)
      .in('role', ['admin', 'a,b'])
      .not('status', 'eq', 'gone')
      .is('deleted_at', null)
      .or((q) => q.gt('age', 18).ilike('name', '%jo%'))
      .order('id', { ascending: false, nullsFirst: false })
      .range(10, 19)
      .toRestPath();
    const q = new URL(path, 'http://x').searchParams;
    expect(path.startsWith('/rest/v1/people?')).toBe(true);
    expect(q.get('select')).toBe('*,company:companies(name)');
    expect(q.get('active')).toBe('eq.true');
    expect(q.get('role')).toBe('in.(admin,"a,b")');
    expect(q.get('status')).toBe('not.eq.gone');
    expect(q.get('deleted_at')).toBe('is.null');
    expect(q.get('or')).toBe('(age.gt.18,name.ilike.%jo%)');
    expect(q.get('order')).toBe('id.desc.nullslast');
    expect(q.get('offset')).toBe('10');
    expect(q.get('limit')).toBe('10');
  });

  it('sends an embedded select to the table data API in the platform format', async () => {
    const { qb, json } = builder();
    const { data, error } = await qb.select('id, company:companies(name)').eq('id', 1);
    expect(error).toBeNull();
    expect(data).toEqual([{ id: 1, company: { name: 'Acme' } }]);
    const [path, init] = json.mock.calls[0] as unknown as [string, { headers: Record<string, string> }];
    expect(path).toContain('/rest/v1/people?select=id%2Ccompany%3Acompanies%28name%29');
    expect(init.headers['X-Basefyio-Compat']).toBe('platform');
  });

  it('keeps single() working on an embedded select', async () => {
    const { qb } = builder();
    const { data } = await qb.select('*, company:companies(*)').eq('id', 1).single();
    expect(data).toEqual({ id: 1, company: { name: 'Acme' } });
  });

  it('still sends a plain select as SQL', async () => {
    const json = vi.fn(async () => ({ rows: [{ id: 1 }] }));
    const qb = new QueryBuilder({ json } as never, 'p1', 'people');
    await qb.select('id, name');
    expect((json.mock.calls[0] as unknown[])[0]).toBe('/sql/execute');
  });
});
