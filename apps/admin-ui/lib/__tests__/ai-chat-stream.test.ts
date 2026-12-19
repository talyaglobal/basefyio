import { describe, expect, it } from 'vitest';
import { readAiChatStream } from '../ai-chat-stream';
import { createSseParser } from '../sse-parser';

function body(chunks: string[], opts: { failAfter?: Error } = {}): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  let i = 0;
  return new ReadableStream({
    pull(c) {
      if (i < chunks.length) c.enqueue(enc.encode(chunks[i++]));
      else if (opts.failAfter) c.error(opts.failAfter);
      else c.close();
    },
  });
}
const ev = (o: unknown) => `data: ${JSON.stringify(o)}\n\n`;

describe('createSseParser', () => {
  it('emits one event per blank line, across chunk splits and every line ending', () => {
    const got: [string, string][] = [];
    const p = createSseParser((t, d) => got.push([t, d]));
    p.push(': stream open\n\ndata: {"a"');
    p.push(':1}\r');
    p.push('\n\r\nevent: done\rdata: x\rdata:y\r\r');
    // A \r at the very end may be half of \r\n, so that event waits for the next byte.
    expect(got).toEqual([['message', '{"a":1}']]);
    p.push('\n');
    expect(got).toEqual([
      ['message', '{"a":1}'],
      ['done', 'x\ny'],
    ]);
  });
});

describe('readAiChatStream', () => {
  it('builds the reply from deltas, reports each step, and ends on done', async () => {
    const steps: string[] = [];
    const out = await readAiChatStream(
      body([': stream open\n\n', ev({ type: 'delta', text: 'Hel' }), 'data: {"type":"delta",', '"text":"lo"}\r\n\r\n', ev({ type: 'done' })]),
      { onDelta: (f) => steps.push(f) },
    );
    expect(out).toEqual({ reply: 'Hello', streamed: true });
    expect(steps).toEqual(['Hel', 'Hello']);
  });

  it('keeps the partial reply and marks it aborted when the server says the stream was stopped', async () => {
    const out = await readAiChatStream(body([ev({ type: 'delta', text: 'part' }), ev({ type: 'aborted' })]));
    expect(out).toEqual({ reply: 'part', streamed: true, aborted: true });
  });

  it('treats a client-side abort as stopped, keeping what arrived', async () => {
    const ac = new AbortController();
    const abortErr = Object.assign(new Error('The operation was aborted'), { name: 'AbortError' });
    const out = await readAiChatStream(body([ev({ type: 'delta', text: 'half' })], { failAfter: abortErr }), {
      signal: ac.signal,
      onDelta: () => ac.abort(),
    });
    expect(out).toEqual({ reply: 'half', streamed: true, aborted: true });
  });

  it('appends a model error to the reply text', async () => {
    const out = await readAiChatStream(body([ev({ type: 'delta', text: 'a' }), ev({ type: 'error', message: 'Error: quota' })]));
    expect(out).toEqual({ reply: 'a\n\nError: quota', streamed: true, error: 'Error: quota' });
  });

  it('marks a stream that closed without a final event (or broke) as incomplete', async () => {
    expect(await readAiChatStream(body([ev({ type: 'delta', text: 'cut' })]))).toEqual({ reply: 'cut', streamed: true, incomplete: true });
    expect(await readAiChatStream(body([ev({ type: 'delta', text: 'x' })], { failAfter: new TypeError('network') }))).toEqual({
      reply: 'x',
      streamed: true,
      incomplete: true,
    });
  });

  it('ignores malformed frames and unknown event types, and reads a final event without a trailing blank line', async () => {
    const out = await readAiChatStream(body(['data: not json\n\n', ev({ type: 'ping' }), ev({ type: 'delta', text: 'ok' }), 'data: {"type":"done"}']));
    expect(out).toEqual({ reply: 'ok', streamed: true });
  });
});
