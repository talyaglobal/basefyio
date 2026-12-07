import { API_KEY_CACHE_CHANNEL, ApiKeyCacheService, KeyLookup, hashKey } from './api-key-cache.service';
import { readDbLoadConfig } from '../db/db-load.config';

const PROJECT = {
  id: 'p1',
  anonKey: 'anon-1',
  serviceKey: 'svc-1',
  serviceKeyLastUsedAt: null,
  keycloakRealm: 'r1',
  status: 'ACTIVE',
  deactivatedAt: null,
  dataApiEnabled: true,
  restExposedSchemas: [],
};

function setup(env: Record<string, string> = {}, redis?: any) {
  let clock = 1_000_000;
  let middleware: ((params: any, next: (p: any) => Promise<any>) => Promise<any>) | null = null;
  const prisma: any = {
    $use: (fn: any) => {
      middleware = fn;
    },
  };
  const cache = new ApiKeyCacheService(prisma, redis, readDbLoadConfig(env), () => clock);
  cache.onModuleInit();
  const write = async (params: any) => middleware!(params, async () => ({}));
  return {
    cache,
    write,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

const found = (project: any = PROJECT): KeyLookup => ({ project: { ...project }, secretKey: null });

describe('ApiKeyCacheService', () => {
  it('serves a key from memory within the TTL and reloads after it', async () => {
    const { cache, advance } = setup();
    const load = jest.fn().mockResolvedValue(found());
    await cache.lookup('anon-1', load);
    await cache.lookup('anon-1', load);
    expect(load).toHaveBeenCalledTimes(1);
    advance(4_999);
    await cache.lookup('anon-1', load);
    expect(load).toHaveBeenCalledTimes(1);
    advance(2);
    await cache.lookup('anon-1', load);
    expect(load).toHaveBeenCalledTimes(2);
    expect(cache.stats()).toMatchObject({ hits: 2, misses: 2 });
  });

  it('never keeps a status longer than 5 s, whatever the TTL setting says', async () => {
    const { cache, advance } = setup({ API_KEY_CACHE_TTL_MS: '600000' });
    const load = jest.fn().mockResolvedValue(found());
    await cache.lookup('anon-1', load);
    advance(5_001);
    await cache.lookup('anon-1', load);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('caches unknown keys for the short negative TTL', async () => {
    const { cache, advance } = setup();
    const load = jest.fn().mockResolvedValue({ project: null, secretKey: null });
    for (let i = 0; i < 5; i++) await cache.lookup('random-scan-key', load);
    expect(load).toHaveBeenCalledTimes(1);
    expect(cache.stats().negativeHits).toBe(4);
    advance(2_001);
    await cache.lookup('random-scan-key', load);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('drops a project on any Prisma write to it (status change, rotation, deactivation)', async () => {
    const { cache, write } = setup();
    const load = jest.fn().mockResolvedValue(found());
    await cache.lookup('anon-1', load);
    await write({ model: 'Project', action: 'update', args: { where: { id: 'p1' }, data: { status: 'PAUSED', deactivatedAt: new Date() } } });
    await cache.lookup('anon-1', load);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('drops everything on a project write that is not by id (sweeps, updateMany)', async () => {
    const { cache, write } = setup();
    const load = jest.fn().mockResolvedValue(found());
    await cache.lookup('anon-1', load);
    await write({ model: 'Project', action: 'updateMany', args: { where: { status: 'ACTIVE' }, data: { status: 'PAUSED' } } });
    await cache.lookup('anon-1', load);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('drops everything on a secret-key revocation, and unknown keys on a new secret key', async () => {
    const { cache, write } = setup();
    const known = jest.fn().mockResolvedValue(found());
    const unknown = jest.fn().mockResolvedValue({ project: null, secretKey: null });
    await cache.lookup('anon-1', known);
    await cache.lookup('bf_secret_new', unknown);

    await write({ model: 'ProjectSecretKey', action: 'create', args: { data: { keyHash: 'h' } } });
    await cache.lookup('anon-1', known);
    await cache.lookup('bf_secret_new', unknown);
    expect(known).toHaveBeenCalledTimes(1);
    expect(unknown).toHaveBeenCalledTimes(2);

    await write({ model: 'ProjectSecretKey', action: 'update', args: { where: { id: 'k1' }, data: { revokedAt: new Date() } } });
    await cache.lookup('anon-1', known);
    expect(known).toHaveBeenCalledTimes(2);
  });

  it('ignores the guard\'s own "last used" stamp, and reads, and other models', async () => {
    const { cache, write } = setup();
    const load = jest.fn().mockResolvedValue(found());
    await cache.lookup('anon-1', load);
    await write({ model: 'Project', action: 'update', args: { where: { id: 'p1' }, data: { serviceKeyLastUsedAt: new Date() } } });
    await write({ model: 'ProjectSecretKey', action: 'update', args: { where: { id: 'k' }, data: { lastUsedAt: new Date() } } });
    await write({ model: 'Project', action: 'findMany', args: {} });
    await write({ model: 'Team', action: 'update', args: { where: { id: 't' }, data: { name: 'x' } } });
    await cache.lookup('anon-1', load);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('does not store a row read before an invalidation landed', async () => {
    const { cache } = setup();
    let release!: (v: KeyLookup) => void;
    const slow = jest.fn(() => new Promise<KeyLookup>((r) => (release = r)));
    const pending = cache.lookup('anon-1', slow);
    cache.invalidateProject('p1');
    release(found());
    await pending;
    const fresh = jest.fn().mockResolvedValue(found({ ...PROJECT, status: 'DEACTIVATED' }));
    const after = await cache.lookup('anon-1', fresh);
    expect(fresh).toHaveBeenCalledTimes(1);
    expect(after.project?.status).toBe('DEACTIVATED');
  });

  it('shares one query between concurrent misses for the same key', async () => {
    const { cache } = setup();
    const load = jest.fn().mockResolvedValue(found());
    await Promise.all([cache.lookup('anon-1', load), cache.lookup('anon-1', load), cache.lookup('anon-1', load)]);
    expect(load).toHaveBeenCalledTimes(1);
    expect(cache.stats().coalesced).toBe(2);
  });

  it('does not cache a failed lookup', async () => {
    const { cache } = setup();
    const load = jest.fn().mockRejectedValueOnce(new Error('db down')).mockResolvedValue(found());
    await expect(cache.lookup('anon-1', load)).rejects.toThrow('db down');
    await expect(cache.lookup('anon-1', load)).resolves.toMatchObject({ project: { id: 'p1' } });
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('stays within API_KEY_CACHE_MAX_ENTRIES, dropping the oldest', async () => {
    const { cache } = setup({ API_KEY_CACHE_MAX_ENTRIES: '10' });
    for (let i = 0; i < 25; i++) await cache.lookup(`k${i}`, async () => found({ ...PROJECT, id: `p${i}` }));
    expect(cache.stats().size).toBe(10);
    expect(cache.stats().evictions).toBe(15);
  });

  it('API_KEY_CACHE=off: every lookup reaches the database', async () => {
    const { cache } = setup({ API_KEY_CACHE: 'off' });
    const load = jest.fn().mockResolvedValue(found());
    await cache.lookup('anon-1', load);
    await cache.lookup('anon-1', load);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('keeps the cached "last used" stamp in step with the guard\'s write', async () => {
    const { cache } = setup();
    await cache.lookup('svc-1', async () => found());
    const at = new Date();
    cache.noteKeyUse('svc-1', at);
    const again = await cache.lookup('svc-1', async () => found());
    expect(again.project?.serviceKeyLastUsedAt).toBe(at);
  });

  it('tells the other replicas, and applies what they say, but not its own echo', async () => {
    const redis = { publish: jest.fn().mockResolvedValue(1), isReady: () => true };
    const { cache } = setup({}, redis);
    const load = jest.fn().mockResolvedValue(found());
    await cache.lookup('anon-1', load);

    cache.invalidateProject('p1');
    expect(redis.publish).toHaveBeenCalledWith(API_KEY_CACHE_CHANNEL, expect.stringMatching(/\|p1$/));
    const own = redis.publish.mock.calls[0][1] as string;

    await cache.lookup('anon-1', load);
    cache.onBroadcast(own); // its own message comes back: ignored
    await cache.lookup('anon-1', load);
    expect(load).toHaveBeenCalledTimes(2);

    cache.onBroadcast('other-replica|p1');
    await cache.lookup('anon-1', load);
    expect(load).toHaveBeenCalledTimes(3);
    expect(redis.publish).toHaveBeenCalledTimes(1); // a received invalidation is not re-published
  });

  it('keys by hash, never by the key itself', () => {
    expect(hashKey('anon-1')).toMatch(/^[0-9a-f]{64}$/);
    expect(hashKey('anon-1')).not.toContain('anon');
  });
});
