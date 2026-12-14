import { VoyageEmbeddingProvider } from './voyage.provider';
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
  const n = JSON.parse(init.body).input.length;
  const data = Array.from({ length: n }, (_, i) => ({ index: i, embedding: [i, 2] })).reverse();
  return jsonResponse(200, { data, usage: { total_tokens: 4 } });
}
const make = () => new VoyageEmbeddingProvider('voyage-3.5', 'vkey');

describe('VoyageEmbeddingProvider', () => {
  it('sends input_type per intent, Bearer key and omits output_dimension by default', async () => {
    fetchMock.mockImplementation(async (_u: string, init: any) => ok(init));
    const out = await make().embed(['a', 'b'], { intent: 'query' });
    await make().embed(['a']);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.voyageai.com/v1/embeddings');
    expect(init.headers.Authorization).toBe('Bearer vkey');
    const body = JSON.parse(init.body);
    expect(body).toMatchObject({ model: 'voyage-3.5', input_type: 'query' });
    expect(body.output_dimension).toBeUndefined();
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).input_type).toBe('document');
    expect(out.vectors).toEqual([[0, 2], [1, 2]]);
    expect(out.tokenCount).toBe(4);
  });

  it('passes output_dimension and chunks at 128', async () => {
    fetchMock.mockImplementation(async (_u: string, init: any) => ok(init));
    const out = await new VoyageEmbeddingProvider('voyage-3.5', 'k', null, 1024).embed(
      Array.from({ length: 300 }, (_, i) => `t${i}`),
    );
    expect(fetchMock.mock.calls.map(([, i]) => JSON.parse(i.body).input.length)).toEqual([128, 128, 44]);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).output_dimension).toBe(1024);
    expect(out.tokenCount).toBe(12);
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
