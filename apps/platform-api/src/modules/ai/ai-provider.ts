import OpenAI from 'openai';

export type AiProviderName = 'openai' | 'gemini' | 'claude';
export const AI_PROVIDERS: readonly AiProviderName[] = ['openai', 'gemini', 'claude'];

export const DEFAULT_MODELS: Record<AiProviderName, string> = {
  openai: 'gpt-4o-mini',
  gemini: 'gemini-2.5-flash',
  claude: 'claude-haiku-5-5',
};

export interface ProviderMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface CompleteInput {
  provider: AiProviderName;
  apiKey: string;
  model?: string | null;
  messages: ProviderMessage[];
  maxTokens: number;
  temperature: number;
  signal?: AbortSignal;
}

export class AiProviderError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

const TIMEOUT_MS = 60_000;

function readError(body: unknown, fallback: string): string {
  const b = body as { error?: { message?: unknown } | string } | null;
  if (typeof b?.error === 'string') return b.error;
  if (typeof b?.error?.message === 'string') return b.error.message;
  return fallback;
}

async function postJson(url: string, headers: Record<string, string>, body: unknown, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new AiProviderError(readError(json, `The provider answered ${res.status}`), res.status);
  return json as any;
}

/**
 * One chat completion against the provider the project chose, with the project's own key.
 * Plain `fetch` for Gemini and Claude (no extra dependency); the OpenAI SDK for OpenAI.
 */
export async function completeChat(input: CompleteInput): Promise<string> {
  const model = input.model || DEFAULT_MODELS[input.provider];
  const system = input.messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const turns = input.messages.filter((m) => m.role !== 'system');

  if (input.provider === 'openai') {
    const client = new OpenAI({ apiKey: input.apiKey, timeout: TIMEOUT_MS, maxRetries: 0 });
    try {
      const res = await client.chat.completions.create(
        { model, messages: input.messages, max_tokens: input.maxTokens, temperature: input.temperature },
        { signal: input.signal },
      );
      return res.choices[0]?.message?.content ?? '';
    } catch (err: any) {
      throw new AiProviderError(err?.message ?? 'OpenAI request failed', err?.status);
    }
  }

  if (input.provider === 'claude') {
    const json = await postJson(
      'https://api.anthropic.com/v1/messages',
      { 'x-api-key': input.apiKey, 'anthropic-version': '2023-06-01' },
      {
        model,
        max_tokens: input.maxTokens,
        temperature: Math.min(input.temperature, 1),
        ...(system ? { system } : {}),
        messages: turns.map((m) => ({ role: m.role, content: m.content })),
      },
      input.signal,
    );
    return (json?.content ?? [])
      .filter((p: { type?: string }) => p?.type === 'text')
      .map((p: { text?: string }) => p.text ?? '')
      .join('');
  }

  // gemini
  const json = await postJson(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
    { 'x-goog-api-key': input.apiKey },
    {
      ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
      contents: turns.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
      generationConfig: { maxOutputTokens: input.maxTokens, temperature: input.temperature },
    },
    input.signal,
  );
  return (json?.candidates?.[0]?.content?.parts ?? []).map((p: { text?: string }) => p.text ?? '').join('');
}

/** A one-token call that proves the key works for the provider, used before a key is saved. */
export async function verifyKey(provider: AiProviderName, apiKey: string, model?: string | null): Promise<void> {
  await completeChat({
    provider,
    apiKey,
    model,
    messages: [{ role: 'user', content: 'ping' }],
    maxTokens: 8,
    temperature: 0,
  });
}
