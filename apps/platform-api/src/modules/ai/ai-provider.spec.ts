import { completeChat, verifyKey, DEFAULT_MODELS, AiProviderError } from './ai-provider';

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
    await expect(verifyKey('claude', 'bad')).rejects.toMatchObject({ message: 'invalid x-api-key', status: 401 });
    await expect(verifyKey('claude', 'bad')).rejects.toBeInstanceOf(AiProviderError);
  });
});
