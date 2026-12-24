import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTranslator } from 'next-intl';
import functions from '../../messages/en/functions.json';
import { api } from '../api';
import {
  apiBase,
  cronHint,
  cronProblem,
  egressListProblem,
  egressPatternProblem,
  parsePayload,
  filterNavByFunctions,
  formatDuration,
  invocationUrl,
  invocationsQuery,
  isCapabilityAvailable,
  mergeLogLines,
  formatLogTime,
  logTimeZoneLabel,
  nextSince,
  secretProblem,
  slugProblem,
  usageOf,
  type FunctionLogLine,
} from '../functions';

const schedules = createTranslator({ locale: 'en', messages: { functions }, namespace: 'functions.schedules' });
const problems = createTranslator({ locale: 'en', messages: { functions }, namespace: 'functions.problems' });
const overview = createTranslator({ locale: 'en', messages: { functions }, namespace: 'functions.overview' });

const nav = [{ href: '/flows' }, { href: '/functions' }, { href: '/settings' }];

describe('Functions is hidden unless the capability route says available', () => {
  it('shows the entry only for available: true', () => {
    expect(filterNavByFunctions(nav, 'available').map((n) => n.href)).toContain('/functions');
    expect(filterNavByFunctions(nav, 'loading').map((n) => n.href)).not.toContain('/functions');
    expect(filterNavByFunctions(nav, 'unavailable').map((n) => n.href)).toEqual(['/flows', '/settings']);
  });

  it('treats missing, malformed or closed answers as not available', () => {
    expect(isCapabilityAvailable(null)).toBe(false);
    expect(isCapabilityAvailable(undefined)).toBe(false);
    expect(isCapabilityAvailable({})).toBe(false);
    expect(isCapabilityAvailable({ available: false, blockedBy: 'project' })).toBe(false);
    expect(isCapabilityAvailable({ available: 'true' as unknown as boolean })).toBe(false);
    expect(isCapabilityAvailable({ available: true, blockedBy: null, runtime: 'docker' })).toBe(true);
  });
});

describe('invocation URL', () => {
  it('builds it from the configured API base', () => {
    expect(apiBase(undefined)).toBe('https://api.basefyio.com');
    expect(apiBase('https://api.example.com//')).toBe('https://api.example.com');
    expect(invocationUrl('https://api.basefyio.com/', 'hello')).toBe('https://api.basefyio.com/functions/v1/hello');
  });
});

describe('names', () => {
  it('validates slugs', () => {
    expect(slugProblem('hello-world_2', problems)).toBeNull();
    expect(slugProblem('', problems)).not.toBeNull();
    expect(slugProblem('Hello', problems)).not.toBeNull();
    expect(slugProblem('-x', problems)).not.toBeNull();
    expect(slugProblem('secrets', problems)).toMatch(/reserved/);
  });

  it('validates secrets', () => {
    expect(secretProblem('STRIPE_KEY', 'sk_live', problems)).toBeNull();
    expect(secretProblem('stripe', 'v', problems)).not.toBeNull();
    expect(secretProblem('1ABC', 'v', problems)).not.toBeNull();
    expect(secretProblem('BF_TOKEN', 'v', problems)).toMatch(/reserved/);
    expect(secretProblem('OK', '', problems)).not.toBeNull();
    expect(secretProblem('OK', 'x'.repeat(32 * 1024 + 1), problems)).not.toBeNull();
  });
});

describe('log tail', () => {
  const line = (ts: string, message: string, id?: string): FunctionLogLine => ({ id, ts, level: 'log', message });

  it('appends only new lines, by id or by content', () => {
    const a = [line('2026-01-01T00:00:00Z', 'a', '1')];
    expect(mergeLogLines(a, [line('2026-01-01T00:00:00Z', 'a', '1')])).toBe(a);
    expect(mergeLogLines(a, [line('2026-01-01T00:00:01Z', 'b', '2')]).map((l) => l.message)).toEqual(['a', 'b']);
    const b = [line('t1', 'x')];
    expect(mergeLogLines(b, [line('t1', 'x'), line('t2', 'y')]).map((l) => l.message)).toEqual(['x', 'y']);
  });

  it('keeps the newest lines when over the cap', () => {
    const lines = Array.from({ length: 5 }, (_, i) => line(`t${i}`, String(i), String(i)));
    expect(mergeLogLines([], lines, 3).map((l) => l.message)).toEqual(['2', '3', '4']);
  });

  it('moves the since cursor forward only', () => {
    expect(nextSince([line('2026-01-02', 'x'), line('2026-01-01', 'y')], null)).toBe('2026-01-02');
    expect(nextSince([line('2026-01-01', 'x')], '2026-01-05')).toBe('2026-01-05');
    expect(nextSince([], null)).toBeNull();
  });
});

describe('formatting and queries', () => {
  it('formats durations and usage', () => {
    expect(formatDuration(340)).toBe('340 ms');
    expect(formatDuration(1200)).toBe('1.2 s');
    expect(formatDuration(null)).toBe('—');
    expect(usageOf(12, 1_000_000, overview)).toBe('12 of 1,000,000');
    expect(usageOf(12, null, overview)).toBe('12');
  });

  it('builds the invocations query', () => {
    expect(invocationsQuery({})).toBe('?limit=50');
    expect(invocationsQuery({ status: 'error', before: '2026-01-01T00:00:00.000Z', limit: 20 })).toBe(
      '?limit=20&before=2026-01-01T00%3A00%3A00.000Z&status=error',
    );
  });
});

describe('egress allow-list', () => {
  it('accepts hosts, wildcards and the lone star', () => {
    for (const ok of ['*', 'api.example.com', '*.example.com', 'localhost', 'a-b.c1.io']) {
      expect(egressPatternProblem(ok, problems)).toBeNull();
    }
  });

  it('rejects everything else', () => {
    for (const bad of ['', 'API.example.com', '*.', '**', 'a.*.com', 'ex ample.com', 'https://x.com', 'x.com:8080', '-a.com', 'a..com', 'a/b']) {
      expect(egressPatternProblem(bad, problems), bad).not.toBeNull();
    }
  });

  it('checks the whole list', () => {
    expect(egressListProblem(['*'], problems)).toBeNull();
    expect(egressListProblem([], problems)).toBeNull();
    expect(egressListProblem(['a.com', 'a.com'], problems)).toMatch(/duplicate/);
    expect(egressListProblem(Array.from({ length: 51 }, (_, i) => `h${i}.com`), problems)).toMatch(/At most 50/);
    expect(egressListProblem(['a.com', 'Bad'], problems)).toMatch(/"Bad"/);
  });
});

describe('schedule helpers', () => {
  it('parses the optional payload', () => {
    expect(parsePayload('  ')).toEqual({ ok: true, value: undefined });
    expect(parsePayload('{"a":1}')).toEqual({ ok: true, value: { a: 1 } });
    expect(parsePayload('null')).toEqual({ ok: true, value: null });
    expect(parsePayload('{oops')).toEqual({ ok: false });
  });

  it('checks the cron shape and hints common patterns', () => {
    expect(cronProblem('*/5 * * * *', schedules)).toBeNull();
    expect(cronProblem('* * * *', schedules)).not.toBeNull();
    expect(cronProblem('', schedules)).not.toBeNull();
    expect(cronProblem('* * * * $', schedules)).not.toBeNull();
    const hint = (cron: string) => {
      const found = cronHint(cron);
      return found && schedules('hint', { ...found });
    };
    expect(hint('*/5 * * * *')).toBe('every 5 minutes');
    expect(hint('* * * * *')).toBe('every minute');
    expect(hint('0 * * * *')).toBe('every hour');
    expect(hint('30 2 * * *')).toBe('every day at 02:30 UTC');
    expect(cronHint('1 2 3 4 5')).toBeNull();
    expect(schedules('runs', { ...cronHint('0 */3 * * *')! })).toBe('Runs every 3 hours.');
  });
});

describe('egress and schedules API paths', () => {
  afterEach(() => vi.unstubAllGlobals());

  function stub(body: unknown) {
    const fn = vi.fn(async () => Response.json(body));
    vi.stubGlobal('fetch', fn);
    return fn;
  }
  const last = (fn: ReturnType<typeof vi.fn>) => {
    const [url, init] = fn.mock.calls.at(-1) as unknown as [string, RequestInit | undefined];
    return { url: String(url), method: init?.method ?? 'GET', body: init?.body };
  };

  it('reads and writes the egress list', async () => {
    const f = stub({ hosts: ['*'] });
    await api.functions.egress.get('p1');
    expect(last(f).url).toMatch(/\/projects\/p1\/functions\/egress$/);
    await api.functions.egress.set('p1', ['a.com']);
    expect(last(f)).toMatchObject({ method: 'PUT', body: JSON.stringify({ hosts: ['a.com'] }) });
  });

  it('calls the schedule routes', async () => {
    const f = stub([]);
    await api.functions.schedules.list('p1', 'my fn');
    expect(last(f).url).toMatch(/\/projects\/p1\/functions\/my%20fn\/schedules$/);
    await api.functions.schedules.create('p1', 'h', { cron: '*/5 * * * *', payload: { a: 1 } });
    expect(last(f)).toMatchObject({ method: 'POST', body: JSON.stringify({ cron: '*/5 * * * *', payload: { a: 1 } }) });
    await api.functions.schedules.update('p1', 'h', 's1', { enabled: false });
    expect(last(f).url).toMatch(/\/functions\/h\/schedules\/s1$/);
    expect(last(f)).toMatchObject({ method: 'PATCH', body: JSON.stringify({ enabled: false }) });
    await api.functions.schedules.remove('p1', 'h', 's1');
    expect(last(f).method).toBe('DELETE');
  });
});

describe('log times name their time zone (feedback #615)', () => {
  it('shows the time of day in the given zone, not always UTC', () => {
    expect(formatLogTime('2026-12-20T21:07:52.038Z', 'UTC')).toBe('21:07:52.038');
    expect(formatLogTime('2026-12-20T21:07:52.038Z', 'Europe/Istanbul')).toBe('00:07:52.038');
  });

  it('labels the zone', () => {
    const at = new Date('2026-12-20T21:07:52Z');
    expect(logTimeZoneLabel(at, 'Europe/Istanbul')).toBe('GMT+3');
    expect(logTimeZoneLabel(at, 'UTC')).toBe('UTC');
  });

  it('leaves an unreadable timestamp as it is', () => {
    expect(formatLogTime('not a date')).toBe('not a date');
  });
});
