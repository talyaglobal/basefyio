import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { DELETE, GET } from '@/app/api/proxy/[...path]/route';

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

  // Exports and backups are streamed through, byte for byte, with their length (#417).
  it('streams a ZIP download through with its length and file name', async () => {
    const bytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0xff, 0x00, 0x80]);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(bytes, {
          status: 200,
          headers: {
            'content-type': 'application/zip',
            'content-length': String(bytes.length),
            'content-disposition': 'attachment; filename="p.zip"',
          },
        }),
      ),
    );
    const res = await GET(new NextRequest('http://app.test/api/proxy/projects/p/export/jobs/1/download', { headers: { host: 'app.test' } }), {
      params: Promise.resolve({ path: ['projects', 'p', 'export', 'jobs', '1', 'download'] }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-length')).toBe('7');
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="p.zip"');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes);
  });

  // A function's stored source is application/gzip; reading it as text broke the header (#530).
  it('passes a gzip body through byte for byte', async () => {
    const bytes = new Uint8Array([0x1f, 0x8b, 0x08, 0x00, 0xff, 0x80]);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(bytes, { status: 200, headers: { 'content-type': 'application/gzip' } })));
    const res = await call('v1/projects/p/functions/f/versions/1/source');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes);
  });

  // Only JSON answers may be read as text: decoding anything else replaces every byte that is not UTF-8.
  it.each(['audio/mpeg', 'video/mp4', 'font/woff2', 'application/wasm', 'application/x-custom', 'text/csv; charset=iso-8859-9'])(
    'passes a stored %s file through byte for byte',
    async (type) => {
      const bytes = new Uint8Array([0xef, 0xbb, 0xbf, 0x49, 0xff, 0xfb, 0x90, 0x00, 0xfd, 0x80]);
      vi.stubGlobal(
        'fetch',
        vi.fn(async () =>
          new Response(bytes, {
            status: 200,
            headers: { 'content-type': type, 'content-length': '10', 'content-disposition': 'attachment; filename="a"', 'x-export-errors': '2' },
          }),
        ),
      );
      const res = await call('projects/p/storage/buckets/b/objects/download');
      expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes);
      expect(res.headers.get('content-type')).toBe(type);
      expect(res.headers.get('content-disposition')).toBe('attachment; filename="a"');
      expect(res.headers.get('x-export-errors')).toBe('2');
    },
  );

  it('tells the browser how long to wait after a 429', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ message: 'slow down' }, { status: 429, headers: { 'retry-after': '30' } })));
    const res = await call('projects/p');
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('30');
  });
});
