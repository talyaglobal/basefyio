import OpenAI from 'openai';

export type AiProviderName = 'openai' | 'gemini' | 'claude';
export const AI_PROVIDERS: readonly AiProviderName[] = ['openai', 'gemini', 'claude'];

export const DEFAULT_MODELS: Record<AiProviderName, string> = {
  openai: 'gpt-4o-mini',
  gemini: 'gemini-3.8-flash',
  claude: 'claude-sonnet-5-5',
};

/** Models offered as suggestions in the settings screen; the field still accepts any model id. */
export const SUGGESTED_MODELS: Record<AiProviderName, string[]> = {
  openai: ['gpt-4o-mini', 'gpt-4o'],
  gemini: ['gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite'],
  claude: ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5'],
};

export type AiProviderErrorKind =
  | 'invalid_key'
  | 'permission'
  | 'quota'
  | 'rate_limited'
  | 'model_not_found'
  | 'unreachable'
  | 'refused'
  | 'empty'
  | 'other';

const PROVIDER_LABEL: Record<AiProviderName, string> = {
  openai: 'OpenAI',
  gemini: 'Google Gemini',
  claude: 'Anthropic Claude',
};

/**
 * Remove anything that looks like an API key from a provider message before it is logged or shown:
 * OpenAI echoes part of a rejected key ("Incorrect API key provided: sk-...abcd"). The project's own
 * key, when known, is removed verbatim as well.
 */
export function redactSecrets(text: string, secret?: string | null): string {
  let out = String(text ?? '');
  if (secret && secret.length >= 6) out = out.split(secret).join('[key]');
  return out
    .replace(/sk-ant-[A-Za-z0-9._*-]{4,}/g, '[key]')
    .replace(/sk-[A-Za-z0-9._*-]{6,}/g, '[key]')
    .replace(/AIza[0-9A-Za-z_*-]{6,}/g, '[key]')
    .replace(/(api[_ -]?key[^:]{0,20}:\s*)\S+/gi, '$1[key]');
}

function classify(status: number | undefined, message: string): AiProviderErrorKind {
  const m = message.toLowerCase();
  if (status === 401 || /invalid.*(api )?key|incorrect api key|api key not valid|authentication/.test(m)) return 'invalid_key';
  if (status === 403) return 'permission';
  if (status === 404 || /model.*(not found|does not exist|not supported)/.test(m)) return 'model_not_found';
  if (status === 402 || /insufficient[_ ]quota|billing|credit balance|exceeded your current quota/.test(m)) return 'quota';
  if (status === 429) return 'rate_limited';
  if (status === undefined || status >= 500) return 'unreachable';
  return 'other';
}

function describe(kind: AiProviderErrorKind, provider: AiProviderName, status: number | undefined, detail: string): string {
  const who = PROVIDER_LABEL[provider];
  const tail = detail ? `: ${detail.slice(0, 200)}` : '';
  switch (kind) {
    case 'invalid_key':
      return `${who} rejected the API key (${status ?? 401})${tail}`;
    case 'permission':
      return `${who} says this key is not allowed to use that model or API (${status ?? 403})${tail}`;
    case 'quota':
      return `${who} reports no remaining quota or credit on this key${tail}`;
    case 'rate_limited':
      return `${who} is rate limiting this key; try again in a moment${tail}`;
    case 'model_not_found':
      return `${who} does not know that model${tail}`;
    case 'unreachable':
      return `${who} could not be reached${status ? ` (${status})` : ''}${tail}`;
    case 'refused':
      return `${who} declined to answer this request${tail}`;
    case 'empty':
      return `${who} returned an empty answer${tail}`;
    default:
      return `${who} returned an error${status ? ` (${status})` : ''}${tail}`;
  }
}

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
    readonly kind: AiProviderErrorKind = 'other',
  ) {
    super(message);
  }
}

/** Build a classified, secret-free error from whatever a provider (or the network) threw. */
function providerError(provider: AiProviderName, status: number | undefined, raw: string, secret?: string): AiProviderError {
  const detail = redactSecrets(raw, secret);
  const kind = classify(status, raw);
  return new AiProviderError(describe(kind, provider, status, detail), status, kind);
}

const TIMEOUT_MS = 60_000;

function readError(body: unknown, fallback: string): string {
  const b = body as { error?: { message?: unknown } | string } | null;
  if (typeof b?.error === 'string') return b.error;
  if (typeof b?.error?.message === 'string') return b.error.message;
  return fallback;
}

async function postJson(
  provider: AiProviderName,
  secret: string,
  url: string,
  headers: Record<string, string>,
  body: unknown,
  signal?: AbortSignal,
) {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  } catch (err: any) {
    // A caller abort must stay an abort; everything else is a network problem.
    if (signal?.aborted) throw err;
    throw providerError(provider, undefined, err?.name === 'TimeoutError' ? 'the request timed out' : (err?.message ?? 'network error'), secret);
  }
  const json = await res.json().catch(() => null);
  if (!res.ok) throw providerError(provider, res.status, readError(json, `The provider answered ${res.status}`), secret);
  return json as any;
}

/**
 * One chat completion against the provider the project chose, with the project's own key.
 * Plain `fetch` for Gemini and Claude (no extra dependency); the OpenAI SDK for OpenAI.
 */
export async function completeChat(input: CompleteInput): Promise<string> {
  return (await completeChatDetailed(input)).text;
}

export interface ChatResult {
  text: string;
  /** Tokens the provider reports it billed. 0 when the provider did not report them. */
  inputTokens: number;
  outputTokens: number;
  model: string;
}

const count = (n: unknown): number => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.floor(n) : 0);

/** Same call as completeChat, with the token counts the provider reported (used to meter platform keys). */
export async function completeChatDetailed(input: CompleteInput): Promise<ChatResult> {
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
      return {
        text: res.choices[0]?.message?.content ?? '',
        inputTokens: count(res.usage?.prompt_tokens),
        outputTokens: count(res.usage?.completion_tokens),
        model,
      };
    } catch (err: any) {
      if (input.signal?.aborted || err?.name === 'AbortError') throw err;
      throw providerError('openai', err?.status, err?.message ?? 'OpenAI request failed', input.apiKey);
    }
  }

  if (input.provider === 'claude') {
    // No `temperature`: current Claude models reject sampling parameters.
    const json = await postJson(
      'claude',
      input.apiKey,
      'https://api.anthropic.com/v1/messages',
      { 'x-api-key': input.apiKey, 'anthropic-version': '2023-06-01' },
      {
        model,
        max_tokens: input.maxTokens,
        ...(system ? { system } : {}),
        messages: turns.map((m) => ({ role: m.role, content: m.content })),
      },
      input.signal,
    );
    if (json?.stop_reason === 'refusal') {
      throw new AiProviderError(describe('refused', 'claude', undefined, ''), undefined, 'refused');
    }
    return {
      text: (json?.content ?? [])
        .filter((p: { type?: string }) => p?.type === 'text')
        .map((p: { text?: string }) => p.text ?? '')
        .join(''),
      inputTokens: count(json?.usage?.input_tokens),
      outputTokens: count(json?.usage?.output_tokens),
      model,
    };
  }

  // gemini
  const json = await postJson(
    'gemini',
    input.apiKey,
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
    { 'x-goog-api-key': input.apiKey },
    {
      ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
      contents: turns.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
      generationConfig: { maxOutputTokens: input.maxTokens, temperature: input.temperature },
    },
    input.signal,
  );
  if (json?.promptFeedback?.blockReason) {
    throw new AiProviderError(describe('refused', 'gemini', undefined, String(json.promptFeedback.blockReason)), undefined, 'refused');
  }
  // Gemini bills its internal "thinking" tokens as output, so they count towards the output total.
  return {
    text: (json?.candidates?.[0]?.content?.parts ?? []).map((p: { text?: string }) => p.text ?? '').join(''),
    inputTokens: count(json?.usageMetadata?.promptTokenCount),
    outputTokens: count(json?.usageMetadata?.candidatesTokenCount) + count(json?.usageMetadata?.thoughtsTokenCount),
    model,
  };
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
