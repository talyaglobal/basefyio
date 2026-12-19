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

/**
 * One piece of a streamed completion: text as it arrives, and the token counts
 * the provider reported so far. `complete` says the output count covers all the
 * text sent before it (false for Claude's message_start, which only knows the input).
 * The last piece of a finished stream is always a complete usage piece.
 */
export type StreamPiece =
  | { type: 'text'; text: string }
  | { type: 'usage'; inputTokens: number; outputTokens: number; complete: boolean };

/**
 * The `data:` payloads of a text/event-stream body, one string per event.
 * Line endings may be \n, \r\n or \r and may be split across chunks.
 */
export async function* sseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let data: string[] = [];
  const line = (text: string): string | null => {
    if (text === '') {
      const out = data.length ? data.join('\n') : null;
      data = [];
      return out;
    }
    if (text.startsWith('data:')) data.push(text.slice(text[5] === ' ' ? 6 : 5));
    return null;
  };
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      for (;;) {
        const nl = buffer.search(/[\r\n]/);
        if (nl < 0 || (buffer[nl] === '\r' && nl === buffer.length - 1)) break;
        const sep = buffer[nl] === '\r' && buffer[nl + 1] === '\n' ? 2 : 1;
        const event = line(buffer.slice(0, nl));
        buffer = buffer.slice(nl + sep);
        if (event !== null) yield event;
      }
    }
    buffer += decoder.decode();
    for (const rest of buffer.split(/\r\n|\r|\n/)) {
      const event = line(rest);
      if (event !== null) yield event;
    }
    const last = line('');
    if (last !== null) yield last;
  } finally {
    // Leaving early (Stop, an error) closes the provider connection too.
    reader.cancel().catch(() => {});
  }
}

/** Longest a streamed answer may take in total, however often the provider sends keep-alive pings. */
const STREAM_MAX_MS = 5 * 60_000;

export interface StreamInput extends CompleteInput {
  /** Overrides for tests: idle limit (default 60 s) and total limit (default 5 min). */
  limits?: { idleMs?: number; totalMs?: number };
}

/**
 * The same completion as completeChatDetailed, streamed: Claude and Gemini over
 * their SSE endpoints with plain `fetch`, same key, model and limits. `signal`
 * aborts the provider request (Stop in the panel). Two limits: an idle one
 * (60 s without content; Claude's keep-alive pings do not count) and a total
 * one (5 min). The OpenAI provider is streamed by the caller through its SDK;
 * here it is one plain completion.
 */
export async function* streamChat(input: StreamInput): AsyncGenerator<StreamPiece> {
  if (input.provider === 'openai') {
    const res = await completeChatDetailed(input);
    if (res.text) yield { type: 'text', text: res.text };
    yield { type: 'usage', inputTokens: res.inputTokens, outputTokens: res.outputTokens, complete: true };
    return;
  }
  const provider = input.provider;
  const model = input.model || DEFAULT_MODELS[provider];
  const system = input.messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const turns = input.messages.filter((m) => m.role !== 'system');

  const idleMs = input.limits?.idleMs ?? TIMEOUT_MS;
  const limit = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const bump = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => limit.abort(), idleMs);
  };
  const deadline = setTimeout(() => limit.abort(), input.limits?.totalMs ?? STREAM_MAX_MS);
  const signal = input.signal ? AbortSignal.any([input.signal, limit.signal]) : limit.signal;
  const fail = (err: any): never => {
    if (input.signal?.aborted || (err?.name === 'AbortError' && !limit.signal.aborted)) throw err;
    if (err instanceof AiProviderError) throw err;
    throw providerError(provider, undefined, limit.signal.aborted ? 'the request timed out' : (err?.message ?? 'network error'), input.apiKey);
  };

  const request: { url: string; headers: Record<string, string>; body: unknown } =
    provider === 'claude'
      ? {
          url: 'https://api.anthropic.com/v1/messages',
          headers: { 'x-api-key': input.apiKey, 'anthropic-version': '2023-06-01' },
          // No `temperature`: current Claude models reject sampling parameters.
          body: {
            model,
            max_tokens: input.maxTokens,
            stream: true,
            ...(system ? { system } : {}),
            messages: turns.map((m) => ({ role: m.role, content: m.content })),
          },
        }
      : {
          url: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`,
          headers: { 'x-goog-api-key': input.apiKey },
          body: {
            ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
            contents: turns.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
            generationConfig: { maxOutputTokens: input.maxTokens, temperature: input.temperature },
          },
        };

  bump();
  try {
    let res: Response;
    try {
      res = await fetch(request.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', ...request.headers },
        body: JSON.stringify(request.body),
        signal,
      });
    } catch (err) {
      return fail(err);
    }
    if (!res.ok || !res.body) {
      const text = await res.text().catch(() => '');
      let json: unknown = null;
      try {
        json = JSON.parse(text);
      } catch {}
      throw providerError(provider, res.status, readError(json, `The provider answered ${res.status}`), input.apiKey);
    }

    let inputTokens = 0;
    let outputTokens = 0;
    // Whether the counts cover the whole reply: Claude's come with message_delta at the end, Gemini's with every chunk.
    let countsFinal = false;
    // The provider accepted the request: the prompt counts as consumed from here, counts still unknown.
    yield { type: 'usage', inputTokens, outputTokens, complete: false };
    try {
      for await (const raw of sseData(res.body)) {
        let ev: any;
        try {
          ev = JSON.parse(raw);
        } catch {
          continue;
        }
        // A keep-alive ping is not progress: it must not hold a stalled stream open.
        if (ev?.type !== 'ping') bump();
        if (provider === 'claude') {
          if (ev?.type === 'error') {
            throw providerError('claude', undefined, readError(ev, 'stream error'), input.apiKey);
          }
          if (ev?.type === 'message_start') {
            inputTokens = count(ev.message?.usage?.input_tokens);
            outputTokens = count(ev.message?.usage?.output_tokens);
            // Known from here on even if the stream is stopped: the input was consumed.
            yield { type: 'usage', inputTokens, outputTokens, complete: false };
          } else if (ev?.type === 'content_block_delta' && ev.delta?.type === 'text_delta' && ev.delta.text) {
            yield { type: 'text', text: String(ev.delta.text) };
          } else if (ev?.type === 'message_stop') {
            countsFinal = true;
          } else if (ev?.type === 'message_delta') {
            if (ev.usage?.output_tokens !== undefined) {
              outputTokens = count(ev.usage.output_tokens);
              countsFinal = true;
              yield { type: 'usage', inputTokens, outputTokens, complete: true };
            }
            if (ev.delta?.stop_reason === 'refusal') {
              throw new AiProviderError(describe('refused', 'claude', undefined, ''), undefined, 'refused');
            }
          }
        } else {
          if (ev?.error) throw providerError('gemini', count(ev.error.code) || undefined, readError(ev, 'stream error'), input.apiKey);
          if (ev?.promptFeedback?.blockReason) {
            throw new AiProviderError(describe('refused', 'gemini', undefined, String(ev.promptFeedback.blockReason)), undefined, 'refused');
          }
          const text = (ev?.candidates?.[0]?.content?.parts ?? [])
            .filter((p: { thought?: boolean }) => !p?.thought)
            .map((p: { text?: string }) => p?.text ?? '')
            .join('');
          if (text) yield { type: 'text', text };
          // Gemini repeats cumulative counts in every chunk; the last one is the total (thinking counts as output).
          if (ev?.usageMetadata) {
            inputTokens = count(ev.usageMetadata.promptTokenCount);
            outputTokens = count(ev.usageMetadata.candidatesTokenCount) + count(ev.usageMetadata.thoughtsTokenCount);
            countsFinal = true;
            yield { type: 'usage', inputTokens, outputTokens, complete: true };
          }
        }
      }
    } catch (err) {
      fail(err);
    }
    // A stream that ended without its final counts (cut off) is not complete: the caller estimates the rest.
    yield { type: 'usage', inputTokens, outputTokens, complete: countsFinal };
  } finally {
    if (timer) clearTimeout(timer);
    clearTimeout(deadline);
  }
}

/** Conventional average for English text and SQL; used only when the provider sent no count. */
const CHARS_PER_TOKEN = 4;

/** Token estimate for text the provider did not count (a stream stopped before its counts arrived). */
export function estimateTokens(chars: number): number {
  return chars > 0 ? Math.ceil(chars / CHARS_PER_TOKEN) : 0;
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
