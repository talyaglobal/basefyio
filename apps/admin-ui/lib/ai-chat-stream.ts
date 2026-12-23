/**
 * Reads the body of POST /ai/chat/stream (#161): `data: {"type":"delta","text":…}`
 * events, then one `done`, `aborted` or `error`. Kept apart from lib/api.ts so it
 * can be tested without the app's request layer.
 */

import { createSseParser } from './sse-parser';

export interface AiChatStreamResult {
  reply: string;
  /** False when the plain route answered instead (stream route missing, or the proxy failed first). */
  streamed: boolean;
  aborted?: boolean;
  incomplete?: boolean;
  error?: string;
}

type StreamEvent = { type?: string; text?: unknown; message?: unknown };

export async function readAiChatStream(
  body: ReadableStream<Uint8Array>,
  opts: { signal?: AbortSignal; onDelta?: (full: string) => void } = {},
): Promise<AiChatStreamResult> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let full = '';
  let final = null as AiChatStreamResult | null;

  const parser = createSseParser((_type, data) => {
    if (final) return;
    let event: StreamEvent;
    try {
      event = JSON.parse(data);
    } catch {
      return;
    }
    if (event.type === 'delta' && typeof event.text === 'string') {
      full += event.text;
      opts.onDelta?.(full);
    } else if (event.type === 'done') {
      final = { reply: full, streamed: true };
    } else if (event.type === 'aborted') {
      final = { reply: full, streamed: true, aborted: true };
    } else if (event.type === 'error') {
      // Same as the plain route, which answers a model failure as reply text.
      const msg = typeof event.message === 'string' && event.message ? event.message : 'Error: the model did not answer';
      full = full ? `${full}\n\n${msg}` : msg;
      opts.onDelta?.(full);
      final = { reply: full, streamed: true, error: msg };
    }
  });

  try {
    while (!final) {
      if (opts.signal?.aborted) return { reply: full, streamed: true, aborted: true };
      const { value, done } = await reader.read();
      if (done) {
        parser.push(decoder.decode() + '\n\n');
        break;
      }
      parser.push(decoder.decode(value, { stream: true }));
    }
  } catch (err) {
    if ((err as { name?: string })?.name === 'AbortError' || opts.signal?.aborted) {
      return { reply: full, streamed: true, aborted: true };
    }
    return { reply: full, streamed: true, incomplete: true };
  } finally {
    // Done with this body either way; cancelling a finished stream is a no-op.
    reader.cancel().catch(() => {});
  }
  // No final event: the connection closed early (a deploy or a dropped network).
  return final ?? { reply: full, streamed: true, incomplete: true };
}
