import { google } from 'googleapis';
import { MarketingInsightsService, weightedPosition } from './marketing-insights.service';

describe('weightedPosition', () => {
  it('weighs each day by its impressions', () => {
    // 1 impression at position 10 must not pull a 100-impression day at position 2 to 6
    const p = weightedPosition([
      { impressions: 100, position: 2 },
      { impressions: 1, position: 10 },
    ]);
    expect(p).toBeCloseTo(2.08, 2);
  });
  it('is 0 without impressions', () => {
    expect(weightedPosition([])).toBe(0);
  });
});

const service = (config: Record<string, unknown>) => {
  const s = new MarketingInsightsService({ get: (k: string) => config[k] } as any);
  Object.assign(s as any, { logger: { warn: jest.fn() } });
  return s;
};

describe('Search Console', () => {
  const summary = async (query: (dimension: string) => any) => {
    jest.spyOn(google, 'searchconsole').mockReturnValue({
      sites: { list: async () => ({ data: {} }) },
      sitemaps: { list: async () => { throw new Error('no'); } },
      urlInspection: { index: { inspect: async () => ({ data: {} }) } },
    } as any);
    jest.spyOn(google, 'webmasters').mockReturnValue({
      searchanalytics: { query: async (q: any) => ({ data: { rows: query(q.requestBody.dimensions[0]) } }) },
    } as any);
    return service({ 'marketing.serviceAccountJson': '{"client_email":"a@b.test"}', 'marketing.gscSiteUrl': 'sc-domain:x.test' }).getSearchConsoleSummary() as any;
  };
  afterEach(() => jest.restoreAllMocks());

  it('adds up the days, and goes on without a list that failed', async () => {
    const r = await summary((d) => {
      if (d === 'query') throw new Error('quota');
      return d === 'date' ? [{ keys: ['2026-01-02'], clicks: 1, impressions: 10, position: 4 }, { keys: ['2026-01-01'], clicks: 3, impressions: 30, position: 8 }] : [];
    });
    expect(r.searchPerformance.totals).toEqual({ clicks: 4, impressions: 40, ctr: 10, avgPosition: 7 });
    expect(r.searchPerformance.byDate.map((d: any) => d.date)).toEqual(['2026-01-01', '2026-01-02']);
    expect(r).toMatchObject({ sitemaps: [], searchPerformance: { topQueries: [] } });
  });

  it('says that the figures are missing instead of showing zeros', async () => {
    const r = await summary(() => { throw new Error('quota exceeded'); });
    expect(r).toEqual({ configured: true, siteUrl: 'sc-domain:x.test', error: 'Search Console did not answer: quota exceeded' });
  });
});

describe('GitHub and npm figures', () => {
  const realFetch = global.fetch;
  afterEach(() => { global.fetch = realFetch; });

  it('keeps the packages in order and marks what did not answer', async () => {
    global.fetch = jest.fn(async (url: string) => {
      if (url.includes('api.github.com')) throw new Error('unreachable');
      if (url.includes('pkg-b')) return { ok: false, status: 404 };
      return { ok: true, json: async () => (url.includes('/range/') ? { downloads: [{ day: 'd', downloads: 2 }] } : { downloads: 5 }) };
    }) as any;
    const r: any = await service({ 'marketing.npmPackages': ['pkg-a', 'pkg-b'], 'marketing.githubToken': 'made-up' }).getDistributionStats();
    expect(r.github).toMatchObject({ error: 'unreachable', clones: { error: 'unreachable' }, referrers: [] });
    expect(r.npm).toEqual([
      { package: 'pkg-a', lastDay: 5, lastWeek: 5, lastMonth: 5, daily: [{ day: 'd', downloads: 2 }] },
      { package: 'pkg-b', lastDay: null, lastWeek: null, lastMonth: null },
    ]);
    for (const [, init] of (global.fetch as jest.Mock).mock.calls) expect(init.signal).toBeInstanceOf(AbortSignal);
  });
});
