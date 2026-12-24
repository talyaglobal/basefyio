import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const toastError = vi.hoisted(() => vi.fn());
vi.mock('sonner', () => ({ toast: { error: toastError } }));
vi.mock('@/lib/auth', async (original) => ({
  ...(await original<typeof import('@/lib/auth')>()),
  getAccessToken: () => 'old',
  hasSession: () => true,
  refreshSession: async () => ({ ok: true, tokens: { accessToken: 'new' } }),
}));

import { api } from '@/lib/api';

/** Whether the token had just run out must not change what a refused request tells the person. */
describe('a request refused right after a silent refresh', () => {
  beforeEach(() => { toastError.mockReset(); vi.stubGlobal('window', { location: { pathname: '/dashboard' } }); });
  afterEach(() => vi.unstubAllGlobals());

  function refuseWith(answer: () => Response) {
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) =>
      new Headers(init?.headers).get('authorization') === 'Bearer new'
        ? answer()
        : Response.json({ message: 'Unauthorized' }, { status: 401 })));
  }
  const failure = () => api.projects.startExport('p', {} as never).then(() => { throw new Error('not refused'); }, (e: unknown) => e);

  it('keeps the details of the code', async () => {
    refuseWith(() => Response.json({ code: 'CONFLICT', message: 'Name taken', details: { field: 'name' } }, { status: 409 }));
    expect(await failure()).toMatchObject({ status: 409, code: 'CONFLICT', message: 'Name taken', details: { field: 'name' } });
    expect(toastError).not.toHaveBeenCalled();
  });

  it('offers the plans when a plan limit is reached', async () => {
    refuseWith(() => Response.json({ message: 'Export limit reached' }, { status: 402 }));
    expect(await failure()).toMatchObject({ status: 402 });
    expect(toastError).toHaveBeenCalledExactlyOnceWith('Export limit reached', expect.objectContaining({ action: expect.anything() }));
  });

  it('explains an answer that is not JSON', async () => {
    refuseWith(() => new Response('<html>Bad gateway</html>', { status: 502, headers: { 'content-type': 'text/html' } }));
    const err = (await failure()) as Error & { status?: number };
    expect(err.status).toBe(502);
    expect(err.message).not.toContain('<html>');
    expect(err.message).not.toBe('Request failed: 502');
  });
});
