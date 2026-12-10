import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { DELETE } from '@/app/api/proxy/[...path]/route';

const call = (path: string) =>
  DELETE(new NextRequest(`http://app.test/api/proxy/${path}`, { method: 'DELETE', headers: { host: 'app.test' } }), {
    params: Promise.resolve({ path: path.split('/') }),
  });

describe('dashboard proxy', () => {
  afterEach(() => vi.unstubAllGlobals());

  // A 204 may not carry a body; passing the empty text on threw and answered 502 (#381).
  it('passes a 204 through instead of reporting the backend as unreachable', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204 })));
    const res = await call('v1/projects/p/entities/note');
    expect(res.status).toBe(204);
  });

  it('still passes a JSON answer with its body', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ message: 'in use' }, { status: 409 })));
    const res = await call('v1/projects/p/entities/note');
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ message: 'in use' });
  });
});
