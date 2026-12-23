/**
 * Platform-key metering of POST /ai/chat/stream through the real join of
 * AiService.streamPrepared and streamChat: only fetch (the provider) is faked.
 */
import { AiService, ChatStreamEvent, PreparedChat } from './ai.service';
import { streamChat, AiProviderError } from './ai-provider';

const enc = new TextEncoder();
const ev = (o: unknown) => `event: x\ndata: ${JSON.stringify(o)}\n\n`;
const START = ev({ type: 'message_start', message: { usage: { input_tokens: 1200, output_tokens: 1 } } });
const text = (t: string) => ev({ type: 'content_block_delta', delta: { type: 'text_delta', text: t } });
const END = ev({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 57 } }) + ev({ type: 'message_stop' });

/**
 * A provider response whose body is fed by `script` and errors as fetch does when the request
 * signal aborts. `script` gets `send` and runs as the test drives it.
 */
function provider(script: (send: (s: string) => void, close: () => void) => void | Promise<void>, status = 200) {
  return jest.spyOn(global, 'fetch').mockImplementation(async (_url, init) => {
    const signal = (init as RequestInit).signal as AbortSignal;
    if (status !== 200) return new Response(JSON.stringify({ error: { message: 'nope' } }), { status });
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        let open = true;
        signal.addEventListener('abort', () => {
          if (!open) return;
          open = false;
          c.error(Object.assign(new Error('This operation was aborted'), { name: 'AbortError' }));
        });
        void script(
          (s) => open && c.enqueue(enc.encode(s)),
          () => {
            if (open) {
              open = false;
              c.close();
            }
          },
        );
      },
    });
    return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  });
}

function service() {
  const usage = { assertAllowed: jest.fn(), record: jest.fn().mockResolvedValue(undefined) };
  const svc = new AiService({ get: () => undefined } as any, {} as any, {} as any, {} as any, undefined, undefined, usage as any);
  return { svc, usage };
}

const PLATFORM: Extract<PreparedChat, { kind: 'model' }> = {
  kind: 'model',
  messages: [{ role: 'user', content: 'q'.repeat(400) }],
  own: null,
  platformClaude: { apiKey: 'sk-ant-platform-key', model: 'claude-x' },
  meter: { teamId: 't1', projectId: 'p1', userId: 'u1' },
};
const OWN: Extract<PreparedChat, { kind: 'model' }> = {
  ...PLATFORM,
  platformClaude: null,
  own: { provider: 'claude', apiKey: 'sk-ant-own-key', model: null } as any,
  meter: null,
};

async function collect(gen: AsyncGenerator<ChatStreamEvent>, onEvent?: (e: ChatStreamEvent) => void) {
  const out: ChatStreamEvent[] = [];
  for await (const e of gen) {
    out.push(e);
    onEvent?.(e);
  }
  return out;
}
const tick = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

describe('platform Claude stream metering (real streamChat)', () => {
  it('records a finished stream once with the counts Claude reported', async () => {
    provider((send, close) => {
      send(START + text('Hello') + END);
      close();
    });
    const { svc, usage } = service();
    const out = await collect(svc.streamPrepared(PLATFORM, new AbortController().signal));
    expect(out).toEqual([{ type: 'delta', text: 'Hello' }, { type: 'done' }]);
    expect(usage.record).toHaveBeenCalledTimes(1);
    expect(usage.record).toHaveBeenCalledWith(expect.objectContaining({ provider: 'claude', model: 'claude-x', inputTokens: 1200, outputTokens: 57 }));
  });

  it('records a stopped stream once: input from message_start, output estimated, nothing from the final event', async () => {
    let finish!: () => void;
    provider(async (send, close) => {
      send(START + text('x'.repeat(400)));
      await new Promise<void>((r) => (finish = r));
      send(END);
      close();
    });
    const { svc, usage } = service();
    const ac = new AbortController();
    const out = await collect(svc.streamPrepared(PLATFORM, ac.signal), (e) => {
      if (e.type === 'delta') ac.abort();
    });
    finish?.();
    await tick();
    expect(out).toEqual([{ type: 'delta', text: 'x'.repeat(400) }, { type: 'aborted' }]);
    expect(usage.record).toHaveBeenCalledTimes(1);
    // 400 characters at 4 per token.
    expect(usage.record).toHaveBeenCalledWith(expect.objectContaining({ inputTokens: 1200, outputTokens: 100 }));
  });

  it('records nothing when Claude fails with an error event before sending anything', async () => {
    provider((send, close) => {
      send(ev({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }));
      close();
    });
    const { svc, usage } = service();
    const out = await collect(svc.streamPrepared(PLATFORM, new AbortController().signal));
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ type: 'error' });
    expect((out[0] as any).message).toMatch(/Overloaded/);
    expect(usage.record).not.toHaveBeenCalled();
  });

  it('records nothing when the stream times out before message_start', async () => {
    jest.useFakeTimers({ doNotFake: ['queueMicrotask', 'nextTick', 'setImmediate'] });
    provider((send) => {
      send(': nothing yet\n\n');
    });
    const { svc, usage } = service();
    const done = collect(svc.streamPrepared(PLATFORM, new AbortController().signal));
    await jest.advanceTimersByTimeAsync(61_000);
    const out = await done;
    expect(out).toHaveLength(1);
    expect((out[0] as any).message).toMatch(/timed out/);
    expect(usage.record).not.toHaveBeenCalled();
  });

  it('records a stream that broke after message_start with the reported input', async () => {
    provider((send, close) => {
      send(START + text('abcd') + ev({ type: 'error', error: { type: 'api_error', message: 'Internal error' } }));
      close();
    });
    const { svc, usage } = service();
    const out = await collect(svc.streamPrepared(PLATFORM, new AbortController().signal));
    expect(out[out.length - 1]).toMatchObject({ type: 'error' });
    expect(usage.record).toHaveBeenCalledTimes(1);
    expect(usage.record).toHaveBeenCalledWith(expect.objectContaining({ inputTokens: 1200, outputTokens: 1 }));
  });

  it('estimates the output of a stream that ended cleanly without message_delta (cut off)', async () => {
    provider((send, close) => {
      send(START + text('y'.repeat(80)));
      close();
    });
    const { svc, usage } = service();
    const out = await collect(svc.streamPrepared(PLATFORM, new AbortController().signal));
    expect(out).toEqual([{ type: 'delta', text: 'y'.repeat(80) }, { type: 'done' }]);
    expect(usage.record).toHaveBeenCalledTimes(1);
    // message_start said 1 output token; 80 characters received estimate 20.
    expect(usage.record).toHaveBeenCalledWith(expect.objectContaining({ inputTokens: 1200, outputTokens: 20 }));
  });

  it('never records a project key, finished or stopped', async () => {
    provider((send, close) => {
      send(START + text('hi') + END);
      close();
    });
    const { svc, usage } = service();
    await collect(svc.streamPrepared(OWN, new AbortController().signal));
    const ac = new AbortController();
    await collect(svc.streamPrepared(OWN, ac.signal), () => ac.abort());
    expect(usage.record).not.toHaveBeenCalled();
  });
});

describe('streamChat limits', () => {
  const INPUT = {
    provider: 'claude' as const,
    apiKey: 'sk-ant-1234567',
    messages: [{ role: 'user' as const, content: 'hi' }],
    maxTokens: 10,
    temperature: 0,
  };
  async function drain(gen: AsyncGenerator<unknown>) {
    for await (const _ of gen) void _;
  }

  it('times out a stream that sends only keep-alive pings (pings are not progress)', async () => {
    let timer: NodeJS.Timeout | undefined;
    provider((send) => {
      send(START);
      timer = setInterval(() => send(ev({ type: 'ping' })), 10);
    });
    const started = Date.now();
    const err = await drain(streamChat({ ...INPUT, limits: { idleMs: 80, totalMs: 20_000 } })).catch((e) => e);
    clearInterval(timer);
    expect(err).toBeInstanceOf(AiProviderError);
    expect(err.message).toMatch(/timed out/);
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it('stops a stream that keeps sending content at the absolute limit', async () => {
    let timer: NodeJS.Timeout | undefined;
    provider((send) => {
      send(START);
      timer = setInterval(() => send(text('.')), 10);
    });
    const started = Date.now();
    const err = await drain(streamChat({ ...INPUT, limits: { idleMs: 80, totalMs: 200 } })).catch((e) => e);
    clearInterval(timer);
    expect(err).toBeInstanceOf(AiProviderError);
    expect(err.message).toMatch(/timed out/);
    const took = Date.now() - started;
    expect(took).toBeGreaterThanOrEqual(150);
    expect(took).toBeLessThan(5_000);
  });
});
