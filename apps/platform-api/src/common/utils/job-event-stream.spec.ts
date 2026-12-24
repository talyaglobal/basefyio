import { EventEmitter } from 'events';
import { ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import {
  JOB_STREAM_KEEPALIVE_MS,
  JOB_STREAM_MAX_READ_ERRORS,
  JOB_STREAM_QUIET_AFTER_MS,
  JOB_STREAM_QUIET_POLL_MS,
  streamJobEvents,
  type JobStreamStatus,
} from './job-event-stream';

class FakeResponse extends EventEmitter {
  chunks: string[] = [];
  ended = false;
  setHeader = jest.fn();
  flushHeaders = jest.fn();
  write(chunk: string) {
    if (this.ended) throw new Error('write after end');
    this.chunks.push(chunk);
    return true;
  }
  end() {
    this.ended = true;
    this.emit('close');
  }
  events() {
    return this.chunks
      .filter((c) => c.startsWith('event:'))
      .map((c) => {
        const [, type, data] = /^event: (.*)\ndata: (.*)\n\n$/.exec(c)!;
        return [type, JSON.parse(data)];
      });
  }
}

const start = (read: () => Promise<JobStreamStatus | null>, extra: Partial<Parameters<typeof streamJobEvents>[1]> = {}) => {
  const res = new FakeResponse();
  streamJobEvents(res as any, { jobId: 'j1', read, failedFallback: 'Import failed', ...extra });
  return res;
};

describe('streamJobEvents', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('sends state and progress when they change, then the result, and closes', async () => {
    const answers: JobStreamStatus[] = [
      { state: 'active', progress: 0 },
      { state: 'active', progress: { rows: 10 } },
      { state: 'active', progress: { rows: 10 } },
      { state: 'completed', progress: { rows: 10 }, result: { inserted: 10 } },
    ];
    const read = jest.fn(async () => answers.shift()!);
    const res = start(read);
    await jest.advanceTimersByTimeAsync(5_000);
    expect(res.events()).toEqual([
      ['connected', { jobId: 'j1' }],
      ['state', { state: 'active' }],
      ['progress', { rows: 10 }],
      ['state', { state: 'completed' }],
      ['completed', { inserted: 10 }],
    ]);
    expect(res.ended).toBe(true);
    expect(read).toHaveBeenCalledTimes(4);
  });

  it('a read that breaks for a moment does not report the running job as failed', async () => {
    let n = 0;
    const res = start(async () => {
      n += 1;
      if (n === 2) throw new Error('Connection is closed.');
      if (n === 3) throw new ServiceUnavailableException('database restarting');
      return n < 5 ? { state: 'active', progress: { rows: n } } : { state: 'completed', result: { inserted: 5 } };
    });
    await jest.advanceTimersByTimeAsync(20_000);
    expect(res.events().map(([t]) => t)).not.toContain('failed');
    expect(res.events().at(-1)).toEqual(['completed', { inserted: 5 }]);
  });

  it('ends without a final event when the job cannot be read for long, so the client reconnects', async () => {
    const read = jest.fn(async () => Promise.reject(new Error('ECONNREFUSED')));
    const res = start(read);
    await jest.advanceTimersByTimeAsync(120_000);
    expect(read).toHaveBeenCalledTimes(JOB_STREAM_MAX_READ_ERRORS);
    expect(res.events()).toEqual([['connected', { jobId: 'j1' }]]);
    expect(res.ended).toBe(true);
  });

  it.each([
    ['no access', async () => Promise.reject(new ForbiddenException('Not a member')), 'Not a member', undefined],
    ['no such job', async () => null, 'Job not found', undefined],
    ['failed with a reason', async () => ({ state: 'failed', failedReason: 'Row 3 is broken' }), 'Row 3 is broken', undefined],
    ['failed without one', async () => ({ state: 'failed' }), 'Import failed', { code: 'JOB_IMPORT_FAILED' }],
    ['cancelled', async () => ({ state: 'failed', failedReason: 'Cancelled by user' }), 'Cancelled by user', { code: 'JOB_CANCELLED' }],
  ] as [string, () => Promise<JobStreamStatus | null>, string, object?][])('%s is final', async (_name, read, message, errorCode) => {
    const spy = jest.fn(read as () => Promise<JobStreamStatus | null>);
    const res = start(spy);
    await jest.advanceTimersByTimeAsync(10_000);
    expect(res.events().at(-1)).toEqual(['failed', { error: message, ...(errorCode ? { errorCode } : {}) }]);
    expect(res.ended).toBe(true);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('reads a job that does not move less often and keeps the connection alive', async () => {
    const read = jest.fn(async () => ({ state: 'waiting' }));
    const res = start(read);
    await jest.advanceTimersByTimeAsync(JOB_STREAM_QUIET_AFTER_MS + JOB_STREAM_QUIET_POLL_MS);
    const before = read.mock.calls.length;
    await jest.advanceTimersByTimeAsync(60_000);
    expect(read.mock.calls.length - before).toBe(60_000 / JOB_STREAM_QUIET_POLL_MS);
    expect(res.chunks.filter((c) => c === ': keep-alive\n\n').length).toBeGreaterThanOrEqual(3);
    expect(JOB_STREAM_KEEPALIVE_MS).toBeLessThan(30_000);
    res.emit('close');
  });

  it('stops reading when the client leaves, also in the middle of a read', async () => {
    let release!: (s: JobStreamStatus) => void;
    const read = jest.fn(() => new Promise<JobStreamStatus>((r) => (release = r)));
    const res = start(read);
    res.emit('close');
    release({ state: 'active' });
    await jest.advanceTimersByTimeAsync(10_000);
    expect(read).toHaveBeenCalledTimes(1);
    expect(res.events()).toHaveLength(1);
  });

  it('uses the payload of the route for the final event', async () => {
    const res = start(async () => ({ state: 'completed', result: { database: 1 } }), {
      completed: async (s) => ({ progress: s.result }),
    });
    await jest.advanceTimersByTimeAsync(1_000);
    expect(res.events().at(-1)).toEqual(['completed', { progress: { database: 1 } }]);
  });
});
