import { GoogleEmbeddingProvider } from './google.provider';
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

function ok(init: any) {
  const n = JSON.parse(init.body).requests.length;
  return jsonResponse(200, { embeddings: Array.from({ length: n }, (_, i) => ({ values: [i, 0.5, 1] })) });
}
const make = () => new GoogleEmbeddingProvider('gemini-embedding-001', 'gkey');

describe('GoogleEmbeddingProvider', () => {
  it('uses batchEmbedContents with the key in a header, task types and 1536 output width', async () => {
    fetchMock.mockImplementation(async (_u: string, init: any) => ok(init));
    await make().embed(['q'], { intent: 'query' });
    await make().embed(['d']);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-001:batchEmbedContents');
    expect(url).not.toContain('gkey');
    expect(init.headers['x-goog-api-key']).toBe('gkey');
    const b0 = JSON.parse(init.body).requests[0];
    expect(b0).toMatchObject({ model: 'models/gemini-embedding-001', taskType: 'RETRIEVAL_QUERY', outputDimensionality: 1536 });
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).requests[0].taskType).toBe('RETRIEVAL_DOCUMENT');
  });

  it('honours a configured width and chunks at 100', async () => {
    fetchMock.mockImplementation(async (_u: string, init: any) => ok(init));
    const p = new GoogleEmbeddingProvider('gemini-embedding-001', 'k', null, 768);
    const out = await p.embed(Array.from({ length: 230 }, (_, i) => `t${i}`));
    expect(fetchMock.mock.calls.map(([, i]) => JSON.parse(i.body).requests.length)).toEqual([100, 100, 30]);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).requests[0].outputDimensionality).toBe(768);
    expect(out.vectors).toHaveLength(230);
    expect(out.tokenCount).toBeNull();
  });

  it('rejects a response with missing values', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { embeddings: [{}] }));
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
