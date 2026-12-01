import { pathsTouchedByWrite, CdnPurgeService } from './cdn-purge';

describe('pathsTouchedByWrite', () => {
  it('takes the upload path from the query and the stored name from the result', () => {
    expect(pathsTouchedByWrite({ query: { path: 'a/b.png' } }, { name: 'a/b.png' })).toEqual(['a/b.png']);
  });
  it('collects delete paths and ignores folder prefixes', () => {
    expect(pathsTouchedByWrite({ body: { paths: ['x.txt', 'dir/', '/y.txt'] } }, { deleted: 2 })).toEqual(['x.txt', 'y.txt']);
  });
  it('covers both ends of a move, a copy and a rename', () => {
    expect(
      pathsTouchedByWrite({ body: { sources: ['in/a.txt', 'b.txt'], destFolder: 'out/' } }, {}).sort(),
    ).toEqual(['b.txt', 'in/a.txt', 'out/a.txt', 'out/b.txt']);
    expect(pathsTouchedByWrite({ body: { source: 'a', destination: 'b' } }, {}).sort()).toEqual(['a', 'b']);
  });
});

describe('CdnPurgeService', () => {
  const prisma = { project: { findUnique: jest.fn().mockResolvedValue({ anonKey: 'anon+key' }) } } as never;
  afterEach(() => {
    delete process.env.STORAGE_CDN_URL;
    delete process.env.CLOUDFLARE_API_TOKEN;
    delete process.env.CLOUDFLARE_ZONE_ID;
    jest.restoreAllMocks();
  });

  it('is off until all three settings exist and then does nothing', async () => {
    const f = jest.spyOn(global, 'fetch').mockResolvedValue(new Response('{}'));
    const s = new CdnPurgeService(prisma);
    expect(s.enabled()).toBe(false);
    await s.purge('p1', 'pub', ['a.txt']);
    expect(f).not.toHaveBeenCalled();
  });

  it('purges the exact link the SDK builds, in batches of 30, and survives a failing call', async () => {
    process.env.STORAGE_CDN_URL = 'https://cdn.example.com/';
    process.env.CLOUDFLARE_API_TOKEN = 't';
    process.env.CLOUDFLARE_ZONE_ID = 'z';
    const f = jest.spyOn(global, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }));
    const s = new CdnPurgeService(prisma);
    await s.purge('p1', 'my bucket', ['dir/a b.txt']);
    const body = JSON.parse((f.mock.calls[0][1] as RequestInit).body as string);
    expect(body.files).toEqual([
      'https://cdn.example.com/api/projects/p1/storage/buckets/my%20bucket/objects/download?path=dir%2Fa%20b.txt&apikey=anon%2Bkey',
    ]);
    expect((f.mock.calls[0][1] as RequestInit).headers).toMatchObject({ Authorization: 'Bearer t' });
    await s.purge('p1', 'b', Array.from({ length: 65 }, (_, i) => `f${i}`));
    expect(f).toHaveBeenCalledTimes(1 + 3);
    f.mockRejectedValueOnce(new Error('boom'));
    await expect(s.purge('p1', 'b', ['x'])).resolves.toBeUndefined();
  });
});
