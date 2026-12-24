import { allGitHubBranches, allVercelProjects, isProviderRateLimit } from './provider-lists';

const branches = (n: number, from = 0) => Array.from({ length: n }, (_, i) => ({ name: `b${from + i}`, protected: false }));

describe('allGitHubBranches', () => {
  it('reads past the first hundred', async () => {
    const get = jest.fn(async (page: number) => (page === 1 ? branches(100) : branches(5, 100)));
    expect(await allGitHubBranches(get)).toHaveLength(105);
    expect(get).toHaveBeenCalledTimes(2);
  });
  it('keeps what it has when a later page fails, and reports a failing first page', async () => {
    const later = jest.fn(async (page: number) => {
      if (page > 1) throw new Error('timeout');
      return branches(100);
    });
    expect(await allGitHubBranches(later)).toHaveLength(100);
    await expect(allGitHubBranches(async () => Promise.reject(new Error('timeout')))).rejects.toThrow('timeout');
  });
  it('stops at ten pages', async () => {
    const get = jest.fn(async (page: number) => branches(100, page * 100));
    expect(await allGitHubBranches(get)).toHaveLength(1000);
  });
});

describe('allVercelProjects', () => {
  it.each([
    [1700000000000, { until: '1700000000000' }],
    ['GEZDAMBQ', { from: 'GEZDAMBQ' }],
  ])('follows next = %s', async (next, params) => {
    const get = jest
      .fn()
      .mockResolvedValueOnce({ projects: [{ id: 'a' }], pagination: { next } })
      .mockResolvedValueOnce({ projects: [{ id: 'b' }], pagination: { next: null } });
    expect((await allVercelProjects(get)).map((p) => p.id)).toEqual(['a', 'b']);
    expect(get).toHaveBeenLastCalledWith(params);
  });
  it('ends when a page repeats what is already there', async () => {
    const get = jest.fn().mockResolvedValue({ projects: [{ id: 'a' }], pagination: { next: 5 } });
    expect(await allVercelProjects(get)).toHaveLength(1);
    expect(get).toHaveBeenCalledTimes(2);
  });
});

describe('isProviderRateLimit', () => {
  it('tells a limited connection from a refused one', () => {
    expect(isProviderRateLimit({ response: { status: 429 } })).toBe(true);
    expect(isProviderRateLimit({ response: { status: 403, headers: { 'x-ratelimit-remaining': '0' } } })).toBe(true);
    expect(isProviderRateLimit({ response: { status: 403, headers: { 'retry-after': '60' } } })).toBe(true);
    expect(isProviderRateLimit({ response: { status: 403, data: { message: 'You have exceeded a secondary rate limit' } } })).toBe(true);
    expect(isProviderRateLimit({ response: { status: 403, headers: { 'x-ratelimit-remaining': '4999' } } })).toBe(false);
    expect(isProviderRateLimit({ response: { status: 401 } })).toBe(false);
    expect(isProviderRateLimit(new Error('ETIMEDOUT'))).toBe(false);
  });
});
