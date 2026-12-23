import { completeChat, verifyKey, DEFAULT_MODELS, AiProviderError, redactSecrets, sseData, streamChat, StreamPiece } from './ai-provider';

const ok = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));

describe('completeChat', () => {
  afterEach(() => jest.restoreAllMocks());

  it('calls Claude with the key in x-api-key, the system prompt apart, and returns the text parts', async () => {
    const f = jest.spyOn(global, 'fetch').mockImplementation(() => ok({ content: [{ type: 'text', text: 'Hi ' }, { type: 'text', text: 'there' }] }));
    const out = await completeChat({
      provider: 'claude',
      apiKey: 'sk-ant-1',
      messages: [
        { role: 'system', content: 'be brief' },
        { role: 'user', content: 'hello' },
      ],
      maxTokens: 100,
      temperature: 0.7,
    });
    expect(out).toBe('Hi there');
    const [url, init] = f.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    expect(init.headers).toMatchObject({ 'x-api-key': 'sk-ant-1', 'anthropic-version': '2023-06-01' });
    const body = JSON.parse(init.body as string);
    expect(body).toMatchObject({ model: DEFAULT_MODELS.claude, system: 'be brief', max_tokens: 100 });
    expect(body.messages).toEqual([{ role: 'user', content: 'hello' }]);
  });

  it('calls Gemini with the key in a header (never the URL) and maps assistant to model', async () => {
    const f = jest.spyOn(global, 'fetch').mockImplementation(() => ok({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }));
    const out = await completeChat({
      provider: 'gemini',
      apiKey: 'AIza-1',
      model: 'gemini-x',
      messages: [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'q' },
        { role: 'assistant', content: 'a' },
        { role: 'user', content: 'q2' },
      ],
      maxTokens: 50,
      temperature: 0.2,
    });
    expect(out).toBe('ok');
    const [url, init] = f.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-x:generateContent');
    expect(url).not.toContain('AIza');
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe('AIza-1');
    const body = JSON.parse(init.body as string);
    expect(body.systemInstruction.parts[0].text).toBe('sys');
    expect(body.contents.map((c: { role: string }) => c.role)).toEqual(['user', 'model', 'user']);
  });

  it('turns a provider error into an AiProviderError that carries the provider message and status', async () => {
    jest.spyOn(global, 'fetch').mockImplementation(() => Promise.resolve(new Response(JSON.stringify({ error: { message: 'invalid x-api-key' } }), { status: 401 })));
    await expect(verifyKey('claude', 'bad')).rejects.toMatchObject({ status: 401, kind: 'invalid_key' });
    await expect(verifyKey('claude', 'bad')).rejects.toThrow(/Anthropic Claude rejected the API key \(401\)/);
    await expect(verifyKey('claude', 'bad')).rejects.toBeInstanceOf(AiProviderError);
  });

  it('never sends temperature to Claude (current models reject sampling parameters)', async () => {
    const f = jest.spyOn(global, 'fetch').mockImplementation(() => ok({ content: [{ type: 'text', text: 'x' }] }));
    await completeChat({ provider: 'claude', apiKey: 'sk-ant-1', messages: [{ role: 'user', content: 'q' }], maxTokens: 10, temperature: 0.7 });
    expect(JSON.parse((f.mock.calls[0] as [string, RequestInit])[1].body as string)).not.toHaveProperty('temperature');
  });

  it('classifies quota, model and network failures and keeps the key out of the message', async () => {
    const key = 'sk-proj-abcdefghijklmnop';
    jest.spyOn(global, 'fetch').mockImplementation(() =>
      Promise.resolve(new Response(JSON.stringify({ error: { message: `Incorrect API key provided: ${key}. Visit the dashboard.` } }), { status: 401 })),
    );
    const err = await completeChat({ provider: 'gemini', apiKey: key, messages: [{ role: 'user', content: 'q' }], maxTokens: 5, temperature: 0 }).catch((e) => e);
    expect(err.kind).toBe('invalid_key');
    expect(err.message).not.toContain(key);

    jest.spyOn(global, 'fetch').mockImplementation(() => Promise.resolve(new Response(JSON.stringify({ error: { message: 'You exceeded your current quota' } }), { status: 429 })));
    await expect(verifyKey('gemini', 'AIza1234567')).rejects.toMatchObject({ kind: 'quota' });

    jest.spyOn(global, 'fetch').mockImplementation(() => Promise.reject(new TypeError('fetch failed')));
    await expect(verifyKey('claude', 'sk-ant-1234567')).rejects.toMatchObject({ kind: 'unreachable' });
  });

  it('turns a Claude refusal and a Gemini block into honest errors', async () => {
    jest.spyOn(global, 'fetch').mockImplementation(() => ok({ stop_reason: 'refusal', content: [] }));
    await expect(verifyKey('claude', 'sk-ant-1234567')).rejects.toMatchObject({ kind: 'refused' });
    jest.spyOn(global, 'fetch').mockImplementation(() => ok({ promptFeedback: { blockReason: 'SAFETY' } }));
    await expect(verifyKey('gemini', 'AIza1234567')).rejects.toMatchObject({ kind: 'refused' });
  });
});

describe('redactSecrets', () => {
  it('removes provider key shapes and the project key itself', () => {
    expect(redactSecrets('bad key sk-ant-api03-abcDEF123 and AIzaSyA1b2C3d4E5')).not.toMatch(/abcDEF123|A1b2C3d4E5/);
    expect(redactSecrets('Incorrect API key provided: sk-proj-abc***xyz')).not.toContain('abc***xyz');
    expect(redactSecrets('the token my-custom-key-9999 failed', 'my-custom-key-9999')).toBe('the token [key] failed');
  });
});

/** A streamed response body that hands out the given chunks one by one. */
function body(chunks: string[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  let i = 0;
  return new ReadableStream({
    pull(c) {
      if (i < chunks.length) c.enqueue(enc.encode(chunks[i++]));
      else c.close();
    },
  });
}
const sse = (chunks: string[], status = 200) =>
  Promise.resolve(new Response(body(chunks), { status, headers: { 'content-type': 'text/event-stream' } }));
async function all<T>(gen: AsyncGenerator<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const x of gen) out.push(x);
  return out;
}
const INPUT = {
  apiKey: 'sk-ant-1234567',
  messages: [
    { role: 'system' as const, content: 'be brief' },
    { role: 'user' as const, content: 'hello' },
  ],
  maxTokens: 100,
  temperature: 0.3,
};

describe('sseData', () => {
  it('joins data lines per event and handles \\r\\n, \\r and splits across chunks', async () => {
    const out = await all(sseData(body(['data: a\r', '\n\r\n: ping\n\nev', 'ent: x\ndata: b\ndata:c\r\r', 'data: tail'])));
    expect(out).toEqual(['a', 'b\nc', 'tail']);
  });

  it('cancels the body when the reader stops early', async () => {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(c) {
        c.enqueue(new TextEncoder().encode('data: 1\n\n'));
      },
      cancel() {
        cancelled = true;
      },
    });
    for await (const d of sseData(stream)) {
      expect(d).toBe('1');
      break;
    }
    expect(cancelled).toBe(true);
  });
});

describe('streamChat', () => {
  afterEach(() => jest.restoreAllMocks());

  it('streams Claude text deltas and reports the token counts from message_start and message_delta', async () => {
    const f = jest.spyOn(global, 'fetch').mockImplementation(() =>
      sse([
        'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":21,"output_tokens":1}}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Hel"}}\n\nevent: content_block_delta\ndata: {"type":"content_bl',
        'ock_delta","delta":{"type":"text_delta","text":"lo"}}\n\n',
        'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":6}}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n',
      ]),
    );
    const out = await all(streamChat({ ...INPUT, provider: 'claude' }));
    expect(out).toEqual<StreamPiece[]>([
      { type: 'usage', inputTokens: 0, outputTokens: 0, complete: false },
      { type: 'usage', inputTokens: 21, outputTokens: 1, complete: false },
      { type: 'text', text: 'Hel' },
      { type: 'text', text: 'lo' },
      { type: 'usage', inputTokens: 21, outputTokens: 6, complete: true },
      { type: 'usage', inputTokens: 21, outputTokens: 6, complete: true },
    ]);
    const [url, init] = f.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    const sent = JSON.parse(init.body as string);
    expect(sent).toMatchObject({ model: DEFAULT_MODELS.claude, stream: true, system: 'be brief', max_tokens: 100 });
    expect(sent.temperature).toBeUndefined();
  });

  it('streams Gemini from streamGenerateContent with the key in a header, skipping thought parts', async () => {
    const f = jest.spyOn(global, 'fetch').mockImplementation(() =>
      sse([
        'data: {"candidates":[{"content":{"parts":[{"text":"hmm","thought":true},{"text":"A"}]}}],"usageMetadata":{"promptTokenCount":8,"candidatesTokenCount":1}}\r\n\r\n',
        'data: {"candidates":[{"content":{"parts":[{"text":"B"}]}}],"usageMetadata":{"promptTokenCount":8,"candidatesTokenCount":2,"thoughtsTokenCount":3}}\r\n\r\n',
      ]),
    );
    const out = await all(streamChat({ ...INPUT, apiKey: 'AIza1234567', provider: 'gemini', model: 'gemini-x' }));
    expect(out.filter((p) => p.type === 'text')).toEqual([{ type: 'text', text: 'A' }, { type: 'text', text: 'B' }]);
    expect(out[out.length - 1]).toEqual({ type: 'usage', inputTokens: 8, outputTokens: 5, complete: true });
    // Counts arrive with every chunk, so a stream stopped after the first one still knows them.
    expect(out).toContainEqual({ type: 'usage', inputTokens: 8, outputTokens: 1, complete: true });
    const [url, init] = f.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-x:streamGenerateContent?alt=sse');
    expect(url).not.toContain('AIza');
    expect(init.headers).toMatchObject({ 'x-goog-api-key': 'AIza1234567' });
  });

  it('turns an HTTP error, an in-stream error and a refusal into AiProviderError, without the key', async () => {
    jest.spyOn(global, 'fetch').mockImplementation(() =>
      Promise.resolve(new Response(JSON.stringify({ error: { message: 'invalid x-api-key sk-ant-1234567' } }), { status: 401 })),
    );
    const e1 = await all(streamChat({ ...INPUT, provider: 'claude' })).catch((e) => e);
    expect(e1).toBeInstanceOf(AiProviderError);
    expect(e1).toMatchObject({ kind: 'invalid_key', status: 401 });
    expect(e1.message).not.toContain('sk-ant-1234567');

    jest.spyOn(global, 'fetch').mockImplementation(() => sse(['data: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}\n\n']));
    await expect(all(streamChat({ ...INPUT, provider: 'claude' }))).rejects.toThrow(/Overloaded/);

    jest.spyOn(global, 'fetch').mockImplementation(() => sse(['data: {"type":"message_delta","delta":{"stop_reason":"refusal"}}\n\n']));
    await expect(all(streamChat({ ...INPUT, provider: 'claude' }))).rejects.toMatchObject({ kind: 'refused' });
  });

  it('passes the caller abort to fetch and rethrows it as an abort, not a provider error', async () => {
    const ac = new AbortController();
    let seen: AbortSignal | undefined;
    jest.spyOn(global, 'fetch').mockImplementation((_u, init) => {
      seen = (init as RequestInit).signal as AbortSignal;
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(new TextEncoder().encode('data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"x"}}\n\n'));
          seen!.addEventListener('abort', () => c.error(Object.assign(new Error('aborted'), { name: 'AbortError' })));
        },
      });
      return Promise.resolve(new Response(stream, { status: 200 }));
    });
    const gen = streamChat({ ...INPUT, provider: 'claude', signal: ac.signal });
    expect((await gen.next()).value).toEqual({ type: 'usage', inputTokens: 0, outputTokens: 0, complete: false });
    expect((await gen.next()).value).toEqual({ type: 'text', text: 'x' });
    ac.abort();
    expect(seen!.aborted).toBe(true);
    const err = await gen.next().catch((e) => e);
    expect(err).not.toBeInstanceOf(AiProviderError);
    expect(err.name).toBe('AbortError');
  });
});
