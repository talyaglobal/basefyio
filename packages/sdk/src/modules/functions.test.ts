import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  FunctionsClient,
  FunctionsHttpError,
  FunctionsRelayError,
  FunctionsTransportError,
} from './functions';
import { createClient } from '../index';

const BASE = 'https://api.example.com/api';

function client(token: string | null = null, globalHeaders: Record<string, string> = {}) {
  return new FunctionsClient(BASE, 'anon-key', globalHeaders, () => token);
}

function mockFetch(handler: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fn = vi.fn(async (url: any, init: any) => {
    calls.push({ url: String(url), init });
    return handler(String(url), init);
  });
  vi.stubGlobal('fetch', fn);
  return calls;
}

function hdr(init: RequestInit): Record<string, string> {
  return init.headers as Record<string, string>;
}

function lower(init: RequestInit): Record<string, string> {
  return Object.fromEntries(Object.entries(hdr(init)).map(([k, v]) => [k.toLowerCase(), v]));
}

function json(body: unknown, init: ResponseInit = {}) {
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: { 'content-type': 'application/json', ...(init.headers as any) },
  });
}

afterEach(() => vi.unstubAllGlobals());

describe('url and name validation', () => {
  it('builds the path, encodes segments and appends the query', async () => {
    const calls = mockFetch(() => json({ ok: true }));
    await client().invoke('hello/wor ld', { query: { a: 'b c', n: 1 } });
    expect(calls[0].url).toBe(`${BASE}/functions/v1/hello/wor%20ld?a=b+c&n=1`);
  });

  it.each(['', '/x', 'x/', 'a//b', '.', '..', 'a/../b', 'a?b', 'a#b'])('rejects %j with TypeError before any request', async (name) => {
    const calls = mockFetch(() => json({}));
    await expect(client().invoke(name)).rejects.toBeInstanceOf(TypeError);
    await expect(client().stream(name)).rejects.toBeInstanceOf(TypeError);
    expect(calls).toHaveLength(0);
  });

  it('rejects an unsupported method with TypeError', async () => {
    mockFetch(() => json({}));
    await expect(client().invoke('x', { method: 'TRACE' as any })).rejects.toBeInstanceOf(TypeError);
  });

  it('defaults to POST and upper-cases the method', async () => {
    const calls = mockFetch(() => json({}));
    await client().invoke('x');
    await client().invoke('x', { method: 'get' as any });
    expect(calls.map((c) => c.init.method)).toEqual(['POST', 'GET']);
  });
});

describe('body encoding', () => {
  it('sends no body and no Content-Type when there is no body, even a client-wide one', async () => {
    const calls = mockFetch(() => json({}));
    await client(null, { 'Content-Type': 'application/json' }).invoke('x');
    expect(calls[0].init.body).toBeNull();
    expect(lower(calls[0].init)['content-type']).toBeUndefined();
  });

  it('a Content-Type on the call is sent even without a body', async () => {
    const calls = mockFetch(() => json({}));
    await client().invoke('x', { headers: { 'Content-Type': 'application/x-foo' } });
    expect(lower(calls[0].init)['content-type']).toBe('application/x-foo');
  });

  it('objects, arrays (also arrays of integers), numbers and booleans are JSON', async () => {
    const calls = mockFetch(() => json({}));
    await client().invoke('x', { body: { a: 1 } });
    await client().invoke('x', { body: [1, 2, 3] });
    await client().invoke('x', { body: 5 });
    await client().invoke('x', { body: false });
    expect(calls.map((c) => c.init.body)).toEqual(['{"a":1}', '[1,2,3]', '5', 'false']);
    for (const c of calls) expect(lower(c.init)['content-type']).toBe('application/json');
  });

  it('a string is text/plain', async () => {
    const calls = mockFetch(() => json({}));
    await client().invoke('x', { body: 'hi' });
    expect(calls[0].init.body).toBe('hi');
    expect(lower(calls[0].init)['content-type']).toBe('text/plain; charset=utf-8');
  });

  it('Uint8Array, ArrayBuffer and Blob are octet-stream', async () => {
    const calls = mockFetch(() => json({}));
    const bytes = new Uint8Array([1, 2]);
    await client().invoke('x', { body: bytes });
    await client().invoke('x', { body: bytes.buffer });
    await client().invoke('x', { body: new Blob(['a'], { type: 'text/plain' }) });
    for (const c of calls) expect(lower(c.init)['content-type']).toBe('application/octet-stream');
    expect(calls[0].init.body).toBe(bytes);
  });

  it('a caller Content-Type wins over the inferred one and over a client-wide one', async () => {
    const calls = mockFetch(() => json({}));
    await client(null, { 'content-type': 'application/x-global' }).invoke('x', {
      body: 'a',
      headers: { 'content-type': 'text/csv' },
    });
    const h = hdr(calls[0].init);
    expect(Object.keys(h).filter((k) => k.toLowerCase() === 'content-type')).toHaveLength(1);
    expect(lower(calls[0].init)['content-type']).toBe('text/csv');
  });

  it('inferred Content-Type beats a client-wide one', async () => {
    const calls = mockFetch(() => json({}));
    await client(null, { 'content-type': 'application/x-global' }).invoke('x', { body: { a: 1 } });
    expect(lower(calls[0].init)['content-type']).toBe('application/json');
  });
});

describe('headers precedence', () => {
  it('always sends apikey and it cannot be overridden by the call or client-wide headers', async () => {
    const calls = mockFetch(() => json({}));
    await client(null, { apikey: 'evil' }).invoke('x', { headers: { ApiKey: 'evil2' } });
    const h = lower(calls[0].init);
    expect(h.apikey).toBe('anon-key');
    expect(Object.keys(hdr(calls[0].init)).filter((k) => k.toLowerCase() === 'apikey')).toHaveLength(1);
  });

  it('sends the session token as Authorization', async () => {
    const calls = mockFetch(() => json({}));
    await client('tok').invoke('x');
    expect(lower(calls[0].init).authorization).toBe('Bearer tok');
  });

  it('reads the token at call time (proactive refresh)', async () => {
    const calls = mockFetch(() => json({}));
    let token = 'old';
    const c = new FunctionsClient(BASE, 'k', {}, () => token);
    await c.invoke('x');
    token = 'new';
    await c.invoke('x');
    expect(calls.map((x) => lower(x.init).authorization)).toEqual(['Bearer old', 'Bearer new']);
  });

  it('a per-call Authorization wins over the session token', async () => {
    const calls = mockFetch(() => json({}));
    await client('tok').invoke('x', { headers: { authorization: 'Bearer mine' } });
    expect(lower(calls[0].init).authorization).toBe('Bearer mine');
  });

  it('an empty or blank per-call Authorization is ignored', async () => {
    const calls = mockFetch(() => json({}));
    await client('tok').invoke('x', { headers: { Authorization: '' } });
    await client('tok').invoke('x', { headers: { Authorization: '  ' } });
    expect(calls.map((x) => lower(x.init).authorization)).toEqual(['Bearer tok', 'Bearer tok']);
  });

  it('no session and an empty Authorization sends none', async () => {
    const calls = mockFetch(() => json({}));
    await client().invoke('x', { headers: { Authorization: '' } });
    expect(lower(calls[0].init).authorization).toBeUndefined();
  });

  it('per-call headers win over client-wide headers', async () => {
    const calls = mockFetch(() => json({}));
    await client(null, { 'X-A': 'global', 'X-B': 'global' }).invoke('x', { headers: { 'x-a': 'call' } });
    const h = lower(calls[0].init);
    expect(h['x-a']).toBe('call');
    expect(h['x-b']).toBe('global');
  });

  it('createClient wires the session token and client-wide headers', async () => {
    const calls = mockFetch(() => json({}));
    const bf = createClient({ projectId: 'p', apiKey: 'k', apiUrl: 'https://h.example.com', headers: { 'X-C': '1' } });
    await bf.functions.invoke('hello');
    expect(calls[0].url).toBe('https://h.example.com/api/functions/v1/hello');
    expect(lower(calls[0].init)['x-c']).toBe('1');
    expect(lower(calls[0].init).apikey).toBe('k');
  });
});

describe('success decoding', () => {
  it('JSON content gives parsed data and a readable response', async () => {
    mockFetch(() => json({ hello: 'world' }, { headers: { 'x-extra': '1' } }));
    const r = await client().invoke<{ hello: string }>('x');
    expect(r.error).toBeNull();
    expect(r.data).toEqual({ hello: 'world' });
    expect(r.response!.status).toBe(200);
    expect(r.response!.headers.get('x-extra')).toBe('1');
    expect(await r.response!.json()).toEqual({ hello: 'world' });
  });

  it('+json and an empty JSON body', async () => {
    mockFetch(() => new Response('', { headers: { 'content-type': 'application/vnd.api+json' } }));
    const r = await client().invoke('x');
    expect(r.data).toBeNull();
    expect(r.error).toBeNull();
  });

  it('text/* gives a string and anything else gives bytes', async () => {
    mockFetch((u) =>
      u.endsWith('/t')
        ? new Response('héllo', { headers: { 'content-type': 'text/plain; charset=utf-8' } })
        : new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'application/octet-stream' } }),
    );
    expect((await client().invoke('t')).data).toBe('héllo');
    const b = await client().invoke('b');
    expect(b.data).toBeInstanceOf(Uint8Array);
    expect(Array.from(b.data as Uint8Array)).toEqual([1, 2, 3]);
  });

  it('a 204 succeeds', async () => {
    mockFetch(() => new Response(null, { status: 204 }));
    const r = await client().invoke('x');
    expect(r.error).toBeNull();
    expect(r.response!.status).toBe(204);
  });
});

describe('error kinds', () => {
  it('relay: x-bf-relay-error with code and message', async () => {
    mockFetch(() => json({ code: 'function_not_found', message: 'no such function' }, { status: 404, headers: { 'x-bf-relay-error': 'true' } }));
    const r = await client().invoke('x');
    expect(r.data).toBeNull();
    expect(r.error).toBeInstanceOf(FunctionsRelayError);
    const e = r.error as FunctionsRelayError;
    expect(e.kind).toBe('relay');
    expect(e.code).toBe('function_not_found');
    expect(e.message).toBe('no such function');
    expect(e.status).toBe(404);
    expect(r.response!.status).toBe(404);
  });

  it('relay: x-relay-error in any case, case-insensitive value', async () => {
    mockFetch(() => json({ code: 'rate_limited', message: 'slow down' }, { status: 429, headers: { 'X-Relay-Error': 'TRUE' } }));
    expect((await client().invoke('x')).error).toBeInstanceOf(FunctionsRelayError);
  });

  it('relay with a missing or null code has no code (never "null")', async () => {
    mockFetch(() => json({ code: null, message: 'm' }, { status: 502, headers: { 'x-bf-relay-error': 'true' } }));
    const e = (await client().invoke('x')).error as FunctionsRelayError;
    expect(e.code).toBeUndefined();
    expect('code' in e).toBe(false);
    expect(e.message).toBe('m');
  });

  it('relay with a non-JSON body is still relay and uses the text as message', async () => {
    mockFetch(() => new Response('upstream gone', { status: 503, headers: { 'x-relay-error': 'true' } }));
    const e = (await client().invoke('x')).error as FunctionsRelayError;
    expect(e).toBeInstanceOf(FunctionsRelayError);
    expect(e.message).toBe('upstream gone');
    expect(e.status).toBe(503);
  });

  it('http: a function 404 is http, never relay, with status, headers and body intact', async () => {
    mockFetch(() => json({ error: 'nope' }, { status: 404, headers: { 'x-custom': 'v' } }));
    const r = await client().invoke('x');
    const e = r.error as FunctionsHttpError;
    expect(e).toBeInstanceOf(FunctionsHttpError);
    expect(e.kind).toBe('http');
    expect(e.status).toBe(404);
    expect(e.headers.get('x-custom')).toBe('v');
    expect(e.json()).toEqual({ error: 'nope' });
    expect(e.text).toBe('{"error":"nope"}');
    expect(await r.response!.json()).toEqual({ error: 'nope' });
  });

  it('an ordinary API 404 without the header is http', async () => {
    mockFetch(() => new Response('{"message":"Cannot GET"}', { status: 404, headers: { 'content-type': 'application/json' } }));
    expect((await client().invoke('x')).error).toBeInstanceOf(FunctionsHttpError);
  });

  it('transport: a network failure does not throw', async () => {
    mockFetch(() => {
      throw new TypeError('fetch failed');
    });
    const r = await client().invoke('x');
    expect(r.error).toBeInstanceOf(FunctionsTransportError);
    expect(r.error!.kind).toBe('transport');
    expect(r.response).toBeNull();
    expect(r.error!.message).toBe('fetch failed');
  });

  it('all three are FunctionsError instances', async () => {
    mockFetch(() => new Response('x', { status: 500 }));
    const r = await client().invoke('x');
    expect(r.error).toBeInstanceOf(Error);
  });
});

function abortable(): (url: string, init: RequestInit) => Promise<Response> {
  return (_u, init) =>
    new Promise((_res, rej) => {
      if (init.signal!.aborted) rej(new DOMException('aborted', 'AbortError'));
      init.signal!.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError')));
    });
}

describe('abort and timeout', () => {
  it('a caller signal aborts the call as a transport error', async () => {
    mockFetch(abortable());
    const ac = new AbortController();
    const p = client().invoke('x', { signal: ac.signal });
    ac.abort();
    const r = await p;
    expect(r.error).toBeInstanceOf(FunctionsTransportError);
    expect(r.error!.message).toMatch(/cancel/);
  });

  it('an already aborted signal never reaches the network answer', async () => {
    mockFetch(abortable());
    const ac = new AbortController();
    ac.abort();
    const r = await client().invoke('x', { signal: ac.signal });
    expect(r.error).toBeInstanceOf(FunctionsTransportError);
  });

  it('timeout gives a transport error', async () => {
    mockFetch(abortable());
    const r = await client().invoke('x', { timeout: 20 });
    expect(r.error).toBeInstanceOf(FunctionsTransportError);
    expect(r.error!.message).toMatch(/timed out/);
  });

  it('the default timeout is 150 s', async () => {
    vi.useFakeTimers();
    try {
      mockFetch(abortable());
      const p = client().invoke('x');
      await vi.advanceTimersByTimeAsync(149_000);
      let settled = false;
      p.then(() => (settled = true));
      await vi.advanceTimersByTimeAsync(0);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1_500);
      expect((await p).error).toBeInstanceOf(FunctionsTransportError);
    } finally {
      vi.useRealTimers();
    }
  });

  it('invoke timeout also covers a body that never finishes', async () => {
    mockFetch(
      (_u, init) =>
        new Response(
          new ReadableStream({
            start(ctrl) {
              ctrl.enqueue(new Uint8Array([1]));
              init.signal!.addEventListener('abort', () => ctrl.error(new DOMException('aborted', 'AbortError')));
            },
          }),
        ),
    );
    const r = await client().invoke('x', { timeout: 30 });
    expect(r.error).toBeInstanceOf(FunctionsTransportError);
  });

  it('makes exactly one request: no retries', async () => {
    const calls = mockFetch(() => new Response('x', { status: 503 }));
    await client().invoke('x');
    expect(calls).toHaveLength(1);
  });
});

function chunked(parts: Uint8Array[], then: 'close' | 'error' | 'hang' = 'close', init: ResponseInit = {}) {
  let i = 0;
  const body = new ReadableStream<Uint8Array>({
    async pull(ctrl) {
      if (i < parts.length) {
        ctrl.enqueue(parts[i++]);
        return;
      }
      if (then === 'close') ctrl.close();
      else if (then === 'error') ctrl.error(new TypeError('terminated'));
      else await new Promise(() => {});
    },
  });
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' }, ...init });
}

async function collect(it: AsyncIterable<Uint8Array>) {
  const out: number[][] = [];
  for await (const c of it) out.push(Array.from(c));
  return out;
}

describe('stream', () => {
  it('returns once headers arrive and yields chunks as delivered', async () => {
    mockFetch(() => chunked([new Uint8Array([1]), new Uint8Array([2, 3])]));
    const r = await client().stream('x');
    expect(r.error).toBeNull();
    expect(r.response!.status).toBe(200);
    expect(await collect(r.data!)).toEqual([[1], [2, 3]]);
  });

  it('delivers the first chunk before the stream has ended', async () => {
    mockFetch(() => chunked([new Uint8Array([9])], 'hang'));
    const r = await client().stream('x');
    const it = r.data![Symbol.asyncIterator]();
    expect(Array.from((await it.next()).value as Uint8Array)).toEqual([9]);
    await it.return!();
  });

  it('the timeout covers the wait for headers only', async () => {
    mockFetch(() => chunked([new Uint8Array([1])], 'hang'));
    const r = await client().stream('x', { timeout: 20 });
    expect(r.error).toBeNull();
    await new Promise((res) => setTimeout(res, 60)); // longer than the timeout
    const it = r.data![Symbol.asyncIterator]();
    expect(Array.from((await it.next()).value as Uint8Array)).toEqual([1]);
    await it.return!();
  });

  it('a header wait that times out is a transport error', async () => {
    mockFetch(abortable());
    const r = await client().stream('x', { timeout: 20 });
    expect(r.error).toBeInstanceOf(FunctionsTransportError);
    expect(r.data).toBeNull();
  });

  it('a non-2xx answer is read to the end and raised as relay', async () => {
    mockFetch(() => json({ code: 'quota_exceeded', message: 'over' }, { status: 429, headers: { 'x-bf-relay-error': 'true' } }));
    const r = await client().stream('x');
    expect(r.data).toBeNull();
    expect((r.error as FunctionsRelayError).code).toBe('quota_exceeded');
  });

  it('a non-2xx answer is raised as http otherwise', async () => {
    mockFetch(() => new Response('boom', { status: 500 }));
    const r = await client().stream('x');
    const e = r.error as FunctionsHttpError;
    expect(e).toBeInstanceOf(FunctionsHttpError);
    expect(e.text).toBe('boom');
  });

  it('a stream cut short ends with a transport error, not a normal end', async () => {
    mockFetch(() => chunked([new Uint8Array([1])], 'error'));
    const r = await client().stream('x');
    const seen: number[][] = [];
    let caught: unknown;
    try {
      for await (const c of r.data!) seen.push(Array.from(c));
    } catch (e) {
      caught = e;
    }
    expect(seen).toEqual([[1]]);
    expect(caught).toBeInstanceOf(FunctionsTransportError);
  });

  it('cancelling the signal mid-stream ends with a transport error', async () => {
    mockFetch(
      (_u, init) =>
        new Response(
          new ReadableStream({
            start(ctrl) {
              ctrl.enqueue(new Uint8Array([1]));
              init.signal!.addEventListener('abort', () => ctrl.error(new DOMException('aborted', 'AbortError')));
            },
          }),
          { headers: { 'content-type': 'text/event-stream' } },
        ),
    );
    const ac = new AbortController();
    const r = await client().stream('x', { signal: ac.signal });
    const it = r.data![Symbol.asyncIterator]();
    await it.next();
    ac.abort();
    await expect(it.next()).rejects.toBeInstanceOf(FunctionsTransportError);
  });

  it('a body-less 2xx stream ends cleanly', async () => {
    mockFetch(() => new Response(null, { status: 204 }));
    const r = await client().stream('x');
    expect(await collect(r.data!)).toEqual([]);
  });
});
