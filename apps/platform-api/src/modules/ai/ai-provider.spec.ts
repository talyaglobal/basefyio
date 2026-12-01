import { completeChat, verifyKey, DEFAULT_MODELS, AiProviderError, redactSecrets } from './ai-provider';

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
