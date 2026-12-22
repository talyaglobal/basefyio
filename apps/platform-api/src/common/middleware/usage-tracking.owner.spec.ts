import { UsageTrackingMiddleware } from './usage-tracking.middleware';

const REAL = `bf_anon_${'a'.repeat(43)}`;
/** Same first 20 characters, not a key of any project. */
const LOOKALIKE = `${REAL.slice(0, 20)}${'z'.repeat(31)}`;

describe('UsageTrackingMiddleware: whose request it is', () => {
  const findFirst = jest.fn(async ({ where }: any) => (where.OR[0].anonKey === REAL ? { id: 'p1', teamId: 't1' } : null));
  const usage = { trackApiRequest: jest.fn().mockResolvedValue(undefined), trackBandwidth: jest.fn().mockResolvedValue(undefined) };
  const mw = new UsageTrackingMiddleware({ project: { findFirst } } as any, usage as any);
  const call = async (apikey: string) => {
    const next = jest.fn();
    await mw.use({ originalUrl: '/api/rest/v1/items', headers: { apikey } } as any, { write: jest.fn(), end: jest.fn() } as any, next);
    expect(next).toHaveBeenCalled();
  };

  it('charges the key owner once looked up, and never a different key that starts the same', async () => {
    await call(REAL);
    await call(REAL);
    expect(usage.trackApiRequest).toHaveBeenCalledTimes(2);
    expect(findFirst).toHaveBeenCalledTimes(1); // cached
    await call(LOOKALIKE);
    expect(usage.trackApiRequest).toHaveBeenCalledTimes(2);
  });
});
