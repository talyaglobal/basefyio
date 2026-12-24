import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '@/lib/api';

/** Every chat request says which language the interface is in. */
function sent(lang?: string, answer = () => new Response(JSON.stringify({ reply: 'ok' }), { status: 200, headers: { 'content-type': 'application/json' } })) {
  const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => answer());
  vi.stubGlobal('fetch', fetchMock);
  if (lang) vi.stubGlobal('document', { documentElement: { lang }, cookie: '' });
  return () => fetchMock.mock.calls.map(([url, init]) => ({ url: String(url), context: JSON.parse(String(init?.body)).context }));
}

afterEach(() => vi.unstubAllGlobals());

describe('the language of the assistant', () => {
  it('goes with the plain chat', async () => {
    const calls = sent('pt-BR');
    await api.ai.chat('hi', [], { projectId: 'p1', mode: 'ask' });
    expect(calls()).toEqual([{ url: expect.stringContaining('/ai/chat'), context: { projectId: 'p1', mode: 'ask', locale: 'pt-BR' } }]);
  });

  it('goes with the streamed chat and with the plain one it falls back to', async () => {
    let first = true;
    const calls = sent('tr', () => {
      if (!first) return new Response(JSON.stringify({ reply: 'ok' }), { status: 200, headers: { 'content-type': 'application/json' } });
      first = false;
      return new Response('{}', { status: 404 });
    });
    await api.ai.chatStream('hi', [], { mode: 'plan' });
    expect(calls().map((c) => c.context.locale)).toEqual(['tr', 'tr']);
  });

  it('is English when the page does not say', async () => {
    const calls = sent();
    await api.ai.chat('hi', [], {});
    expect(calls()[0].context).toEqual({ locale: 'en' });
  });
});
