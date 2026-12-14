import { OpenAiCompatibleEmbeddingProvider } from './openai-compatible.provider';
import { EmbeddingProviderError } from './embedding-provider';
import { httpRetryPolicy } from './provider-http';

const fetchMock = jest.fn();

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (k: string) => headers[k.toLowerCase()] ?? null },
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

beforeEach(() => {
  httpRetryPolicy.baseDelayMs = 0;
  fetchMock.mockReset();
  (global as any).fetch = fetchMock;
});

function ok(init: any, tokens = 5) {
  const n = JSON.parse(init.body).input.length;
  // return out of order to prove index sorting
  const data = Array.from({ length: n }, (_, i) => ({ index: i, embedding: [i, 1] })).reverse();
  return jsonResponse(200, { data, usage: { total_tokens: tokens } });
}
const make = () =>
  new OpenAiCompatibleEmbeddingProvider('openrouter', 'openai/text-embedding-3-small', 'key', 'https://openrouter.ai/api/v1/', null, {
    'HTTP-Referer': 'https://basefy.io',
    'X-Title': 'basefyio',
  });

describe('OpenAiCompatibleEmbeddingProvider (OpenRouter / Mistral)', () => {
  it('posts to /embeddings with Bearer key and attribution headers', async () => {
    fetchMock.mockImplementation(async (_u: string, init: any) => ok(init));
    const out = await make().embed(['a', 'b']);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://openrouter.ai/api/v1/embeddings');
    expect(init.headers.Authorization).toBe('Bearer key');
    expect(init.headers['HTTP-Referer']).toBe('https://basefy.io');
    expect(init.headers['X-Title']).toBe('basefyio');
    const body = JSON.parse(init.body);
    expect(body).toMatchObject({ model: 'openai/text-embedding-3-small', input: ['a', 'b'] });
    expect(body.dimensions).toBeUndefined();
    expect(out.vectors).toEqual([[0, 1], [1, 1]]);
    expect(out.tokenCount).toBe(5);
    expect(out.dimensions).toBe(2);
  });

  it('sends dimensions when set and none for Mistral', async () => {
    fetchMock.mockImplementation(async (_u: string, init: any) => ok(init));
    await new OpenAiCompatibleEmbeddingProvider('openrouter', 'm', 'k', 'https://x/v1', 768).embed(['a']);
    await new OpenAiCompatibleEmbeddingProvider('mistral', 'mistral-embed', 'k', 'https://api.mistral.ai/v1', null).embed(['a']);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).dimensions).toBe(768);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).dimensions).toBeUndefined();
    expect(fetchMock.mock.calls[1][0]).toBe('https://api.mistral.ai/v1/embeddings');
  });

  it('chunks at 64 texts and keeps order', async () => {
    fetchMock.mockImplementation(async (_u: string, init: any) => ok(init, 1));
    const out = await make().embed(Array.from({ length: 150 }, (_, i) => `t${i}`));
    expect(fetchMock.mock.calls.map(([, i]) => JSON.parse(i.body).input.length)).toEqual([64, 64, 22]);
    expect(out.vectors).toHaveLength(150);
    expect(out.tokenCount).toBe(3);
  });

  it('rejects a response missing vectors', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { data: [] }));
    const err = await make().embed(['a']).catch((e) => e);
    expect(err.kind).toBe('unknown');
  });

  it.each([
    [401, 'auth'],
    [422, 'input'],
  ])('maps HTTP %s to kind %s without retrying', async (status, kind) => {
    fetchMock.mockResolvedValue(jsonResponse(status, { error: { message: 'upstream said no' } }));
    const err = await make().embed(['a']).catch((e) => e);
    expect(err).toBeInstanceOf(EmbeddingProviderError);
    expect(err.kind).toBe(kind);
    expect(err.message).toContain('upstream said no');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('retries 429 and 5xx with backoff, then reports the failure', async () => {
    fetchMock.mockResolvedValue(jsonResponse(429, { error: { message: 'slow down' } }));
    const err = await make().embed(['a']).catch((e) => e);
    expect(err.kind).toBe('quota');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('succeeds when a retry gets a good answer', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(503, { message: 'down' })).mockImplementation(async (_u: string, init: any) => ok(init));
    const out = await make().embed(['a']);
    expect(out.vectors).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
