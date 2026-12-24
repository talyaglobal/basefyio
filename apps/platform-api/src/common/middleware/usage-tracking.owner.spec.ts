import { EventEmitter } from 'node:events';
import { rewriteSupabasePaths } from './supabase-paths.middleware';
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

describe('UsageTrackingMiddleware: a request that reaches a closed project', () => {
  function build(status: string, enforcement?: any) {
    const usage = { trackApiRequest: jest.fn().mockResolvedValue(undefined), trackBandwidth: jest.fn().mockResolvedValue(undefined) };
    const row = { id: 'p1', teamId: 't1', status };
    const findFirst = jest.fn(async ({ where }: any) => (where.status.in.includes(row.status) ? { ...row } : null));
    const mw = new UsageTrackingMiddleware({ project: { findFirst, findUnique: jest.fn(async () => ({ ...row })) } } as any, usage as any, enforcement);
    const call = async (answer: (req: any, res: any) => void, req: any = { headers: { apikey: REAL } }) => {
      const request: any = { originalUrl: '/api/rest/v1/items', ...req };
      const res: any = Object.assign(new EventEmitter(), { write: jest.fn(), end: jest.fn(), setHeader: jest.fn() });
      const next = jest.fn(() => answer(request, res));
      await mw.use(request, res, next);
      res.emit('close');
      return { res, next };
    };
    return { usage, call, row, findFirst };
  }
  const serve = (_: any, res: any) => (res.write('ab'), res.end('cd'));
  const refuse = (req: any, res: any) => ((req.projectStayedClosed = true), res.end('{"code":"project_deactivated"}'));

  it('counts the request that opens it, and its traffic, exactly once', async () => {
    const { usage, call } = build('PAUSED');
    await call(serve);
    expect(usage.trackApiRequest.mock.calls).toEqual([['t1', 'p1']]);
    expect(usage.trackBandwidth.mock.calls).toEqual([['t1', 4, 'p1']]);
  });

  it('counts it for a secret key too', async () => {
    const usage = { trackApiRequest: jest.fn().mockResolvedValue(undefined), trackBandwidth: jest.fn().mockResolvedValue(undefined) };
    const findFirst = jest.fn(async ({ where }: any) =>
      where.project.status.in?.includes('PAUSED') ? { project: { id: 'p1', teamId: 't1', status: 'PAUSED' } } : null,
    );
    const mw = new UsageTrackingMiddleware({ projectSecretKey: { findFirst } } as any, usage as any);
    const res: any = Object.assign(new EventEmitter(), { write: jest.fn(), end: jest.fn(), setHeader: jest.fn() });
    const req: any = { originalUrl: '/api/rest/v1/items', headers: { apikey: `bf_secret_${'s'.repeat(43)}` } };
    await mw.use(req, res, () => serve(req, res));
    expect(usage.trackApiRequest.mock.calls).toEqual([['t1', 'p1']]);
  });

  it('counts every request of a burst once', async () => {
    const { usage, call } = build('PAUSED');
    await Promise.all(Array.from({ length: 20 }, () => call(serve)));
    expect(usage.trackApiRequest).toHaveBeenCalledTimes(20);
    expect(usage.trackBandwidth).toHaveBeenCalledTimes(20);
  });

  it('counts nothing for a request refused because it stayed closed, by key and by path', async () => {
    const { usage, call } = build('PAUSED');
    await call(refuse);
    const byPath: any = { headers: {}, url: '/api/p/p1/storage/v1/object/public/b/f.txt' };
    byPath.originalUrl = byPath.url;
    rewriteSupabasePaths(byPath, {} as any, () => undefined);
    await call(refuse, byPath);
    expect(usage.trackApiRequest).not.toHaveBeenCalled();
    expect(usage.trackBandwidth).not.toHaveBeenCalled();
  });

  it('a refused plan (429) comes first: an organization over its request limit opens nothing', async () => {
    const enforcement = { checkTraffic: jest.fn().mockResolvedValue({ status: 429, body: { code: 'x' }, retryAfterSeconds: 60 }) };
    const { usage, call } = build('PAUSED', enforcement);
    const { next, res } = await call(serve);
    expect(res.statusCode).toBe(429);
    expect(next).not.toHaveBeenCalled();
    expect(usage.trackApiRequest).not.toHaveBeenCalled();
  });

  it('a project in the trash still counts nothing', async () => {
    const { usage, call } = build('DELETED');
    await call(refuse);
    expect(usage.trackApiRequest).not.toHaveBeenCalled();
  });
});
