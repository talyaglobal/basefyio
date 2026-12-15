import { describe, expect, it } from 'vitest';
import {
  apiBase,
  filterNavByFunctions,
  formatDuration,
  invocationUrl,
  invocationsQuery,
  isCapabilityAvailable,
  mergeLogLines,
  nextSince,
  secretProblem,
  slugProblem,
  usageOf,
  type FunctionLogLine,
} from '../functions';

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
    expect(slugProblem('hello-world_2')).toBeNull();
    expect(slugProblem('')).not.toBeNull();
    expect(slugProblem('Hello')).not.toBeNull();
    expect(slugProblem('-x')).not.toBeNull();
    expect(slugProblem('secrets')).toMatch(/reserved/);
  });

  it('validates secrets', () => {
    expect(secretProblem('STRIPE_KEY', 'sk_live')).toBeNull();
    expect(secretProblem('stripe', 'v')).not.toBeNull();
    expect(secretProblem('1ABC', 'v')).not.toBeNull();
    expect(secretProblem('BF_TOKEN', 'v')).toMatch(/reserved/);
    expect(secretProblem('OK', '')).not.toBeNull();
    expect(secretProblem('OK', 'x'.repeat(32 * 1024 + 1))).not.toBeNull();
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
    expect(usageOf(12, 1_000_000)).toBe('12 of 1,000,000');
    expect(usageOf(12, null)).toBe('12');
  });

  it('builds the invocations query', () => {
    expect(invocationsQuery({})).toBe('?limit=50');
    expect(invocationsQuery({ status: 'error', before: '2026-01-01T00:00:00.000Z', limit: 20 })).toBe(
      '?limit=20&before=2026-01-01T00%3A00%3A00.000Z&status=error',
    );
  });
});
