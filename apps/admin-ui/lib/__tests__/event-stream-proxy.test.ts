import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { GET as dataImport } from '@/app/api/proxy/projects/[projectId]/data-imports/jobs/[jobId]/events/route';
import { GET as exportJob } from '@/app/api/proxy/projects/[projectId]/export/jobs/[jobId]/events/route';
import { GET as platformImport } from '@/app/api/proxy/projects/import-supabase/jobs/[jobId]/events/route';
import { GET as realtime } from '@/app/api/proxy/realtime/stream/route';

const params = Promise.resolve({ projectId: 'p', jobId: 'j' });
const routes = { dataImport, exportJob, platformImport, realtime };

describe.each(Object.entries(routes))('event stream of %s', (_name, GET) => {
  afterEach(() => vi.unstubAllGlobals());

  const open = async (url: string, headers: Record<string, string> = {}, answer = () => new Response('data: 1\n\n', { status: 200 })) => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => answer());
    vi.stubGlobal('fetch', fetchMock);
    const res = await GET(new NextRequest(url, { headers }), { params });
    return { res, sent: new Headers(fetchMock.mock.calls[0][1]?.headers), url: String(fetchMock.mock.calls[0][0]) };
  };

  it('passes the session on in the header and streams the events', async () => {
    const { res, sent } = await open('http://app.test/x', { authorization: 'Bearer abc' });
    expect(sent.get('authorization')).toBe('Bearer abc');
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    expect(await res.text()).toBe('data: 1\n\n');
  });

  it('does not accept a token from the address', async () => {
    const { sent, url } = await open('http://app.test/x?token=abc&access_token=abc');
    expect(sent.get('authorization')).toBeNull();
    expect(url).not.toContain('abc');
  });

  it('keeps the status of a refusal', async () => {
    const { res } = await open('http://app.test/x', {}, () => new Response('{}', { status: 401 }));
    expect(res.status).toBe(401);
  });
});
