jest.mock('axios', () => ({ __esModule: true, default: { post: jest.fn() } }));

import axios from 'axios';
import { postJson, withAddressGuard, addressGuardEnabled } from './provider-http';
import { guardedProvider } from './embedding-provider.service';
import { EmbeddingProviderError, type EmbeddingProvider } from './embedding-provider';

/**
 * A project's own embedding endpoint is reached only at public addresses, pinned to the
 * checked address and without following redirects (SEC-1218-15). Platform endpoints are not
 * affected.
 */
describe('embedding address guard', () => {
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
    (axios.post as jest.Mock).mockReset();
  });

  it('refuses a private address before any request is made', async () => {
    global.fetch = jest.fn() as any;
    await expect(withAddressGuard(() => postJson('openai', 'https://127.0.0.1/v1/embeddings', {}, {}))).rejects.toMatchObject({
      kind: 'input',
    });
    await expect(withAddressGuard(() => postJson('openai', 'https://169.254.169.254/x', {}, {}))).rejects.toBeInstanceOf(EmbeddingProviderError);
    expect(global.fetch).not.toHaveBeenCalled();
    expect(axios.post).not.toHaveBeenCalled();
  });

  it('pins the connection and follows no redirect for a public address', async () => {
    (axios.post as jest.Mock).mockResolvedValue({ status: 200, data: '{"data":[]}', headers: {} });
    const out = await withAddressGuard(() => postJson('openai', 'https://93.184.216.34/v1/embeddings', { a: 1 }, { Authorization: 'Bearer k' }));
    expect(out.body).toEqual({ data: [] });
    const [url, body, opts] = (axios.post as jest.Mock).mock.calls[0];
    expect(url).toBe('https://93.184.216.34/v1/embeddings');
    expect(body).toBe('{"a":1}');
    expect(opts.maxRedirects).toBe(0);
    expect(opts.proxy).toBe(false);
    expect(typeof opts.lookup).toBe('function');
    expect(opts.headers.Authorization).toBe('Bearer k');
  });

  it('a redirect answer is an error, not followed', async () => {
    (axios.post as jest.Mock).mockResolvedValue({ status: 302, data: '', headers: { location: 'http://10.0.0.1/' } });
    await expect(withAddressGuard(() => postJson('openai', 'https://93.184.216.34/v1/embeddings', {}, {}))).rejects.toMatchObject({ status: 302 });
    expect(axios.post).toHaveBeenCalledTimes(1);
  });

  it('outside the guard (platform endpoints) the request goes out as before', async () => {
    global.fetch = jest.fn(async () => ({ ok: true, status: 200, text: async () => '{"x":1}', headers: { get: () => null } })) as any;
    await expect(postJson('ollama', 'http://10.0.0.5:11434/api/embed', {}, {})).resolves.toMatchObject({ body: { x: 1 } });
    expect(axios.post).not.toHaveBeenCalled();
  });

  it('guardedProvider runs every request of the provider inside the guard', async () => {
    global.fetch = jest.fn() as any;
    const inner: EmbeddingProvider = {
      id: 'openai',
      model: 'm',
      endpoint: 'https://10.1.2.3',
      embed: async () => {
        await postJson('openai', 'https://10.1.2.3/v1/embeddings', {}, {});
        return { vectors: [], tokens: 0 } as any;
      },
    };
    const g = guardedProvider(inner);
    expect(g.endpoint).toBe('https://10.1.2.3');
    await expect(g.embed(['x'])).rejects.toBeInstanceOf(EmbeddingProviderError);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('EMBEDDING_BASEURL_GUARD=off turns it off', () => {
    expect(addressGuardEnabled({})).toBe(true);
    expect(addressGuardEnabled({ EMBEDDING_BASEURL_GUARD: 'off' })).toBe(false);
  });
});
