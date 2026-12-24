import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTranslator } from 'next-intl';
import functions from '../../messages/en/functions.json';
import { api } from '../api';
import {
  LOG_SEARCH_MAX,
  bucketLabel,
  compareLogIds,
  fillMetricsSeries,
  isKnownTimeZone,
  levelFilterParam,
  logsQuery,
  metricsSummaryText,
  minCallsProblem,
  nextAfterCursor,
  normalizeLogSearch,
  parseEmailList,
  ratePct,
  retryNote,
  shortenText,
  thresholdProblem,
  timeZoneOptions,
  webhookUrlProblem,
  SCHEDULE_STATUS_TONE,
  type FunctionMetrics,
  type MetricsPoint,
} from '../functions';

const schedules = createTranslator({ locale: 'en', messages: { functions }, namespace: 'functions.schedules' });
const problems = createTranslator({ locale: 'en', messages: { functions }, namespace: 'functions.problems' });
const summary = createTranslator({ locale: 'en', messages: { functions }, namespace: 'functions.metrics.summary' });

const point = (t: string, calls: number): MetricsPoint => ({
  t, calls, errors: 0, rejected: 0, coldStarts: 0, p50Ms: 10, p95Ms: 20, avgCpuMs: 5,
});

describe('fillMetricsSeries', () => {
  it('fills empty buckets from `from` to `to` and keeps the server points', () => {
    const out = fillMetricsSeries({
      from: '2026-12-17T10:00:00.000Z',
      to: '2026-12-17T10:30:00.000Z',
      bucketSeconds: 600,
      series: [point('2026-12-17T10:10:00.000Z', 4)],
    });
    expect(out.map((p) => p.t)).toEqual([
      '2026-12-17T10:00:00.000Z',
      '2026-12-17T10:10:00.000Z',
      '2026-12-17T10:20:00.000Z',
      '2026-12-17T10:30:00.000Z',
    ]);
    expect(out[1].calls).toBe(4);
    expect(out[0]).toMatchObject({ calls: 0, errors: 0, p50Ms: null, p95Ms: null, avgCpuMs: null });
  });

  it('aligns the first bucket down to a multiple of the bucket size', () => {
    const out = fillMetricsSeries({
      from: '2026-12-17T10:03:00.000Z',
      to: '2026-12-17T10:12:00.000Z',
      bucketSeconds: 300,
      series: [],
    });
    expect(out.map((p) => p.t)).toEqual([
      '2026-12-17T10:00:00.000Z',
      '2026-12-17T10:05:00.000Z',
      '2026-12-17T10:10:00.000Z',
    ]);
  });

  it('returns the series unchanged when the window or step is unusable', () => {
    const series = [point('2026-12-17T10:00:00.000Z', 1)];
    expect(fillMetricsSeries({ from: 'x', to: 'y', bucketSeconds: 60, series })).toEqual(series);
    expect(fillMetricsSeries({ from: '2026-12-17T10:00:00Z', to: '2026-12-17T11:00:00Z', bucketSeconds: 0, series })).toEqual(series);
  });

  it('keeps a server point that is off the grid', () => {
    const out = fillMetricsSeries({
      from: '2026-12-17T10:00:00.000Z',
      to: '2026-12-17T10:10:00.000Z',
      bucketSeconds: 600,
      series: [point('2026-12-17T10:04:00.000Z', 2)],
    });
    expect(out.map((p) => p.calls)).toEqual([0, 2, 0]);
  });
});

describe('metrics helpers', () => {
  it('computes rates with one decimal and null without calls', () => {
    expect(ratePct(1, 3)).toBe(33.3);
    expect(ratePct(0, 0)).toBeNull();
    expect(ratePct(5, 5)).toBe(100);
  });

  it('writes a plain summary for screen readers', () => {
    const m = {
      totals: { calls: 1200, errors: 12, serverErrors: 3, rejected: 2, coldStarts: 4, p50Ms: 40, p95Ms: 1500, avgCpuMs: 8 },
    } as FunctionMetrics;
    const s = metricsSummaryText(m, summary);
    expect(s.calls).toContain('1,200 calls');
    expect(s.calls).toContain('(1%)');
    expect(s.duration).toContain('40 ms');
    expect(s.duration).toContain('1.5 s');
    expect(s.cpu).toContain('4 cold starts');
  });

  it('labels buckets by time of day or date', () => {
    expect(bucketLabel('not a date', '1h')).toBe('');
    expect(bucketLabel('2026-12-17T10:00:00.000Z', '7d')).toMatch(/Dec/);
  });
});

describe('log filters and the live-tail cursor', () => {
  it('sends no level filter for none or all levels, a sorted list otherwise', () => {
    expect(levelFilterParam(undefined)).toBeNull();
    expect(levelFilterParam([])).toBeNull();
    expect(levelFilterParam(['debug', 'info', 'log', 'warn', 'error'])).toBeNull();
    expect(levelFilterParam(['error', 'warn'])).toBe('warn,error');
    expect(levelFilterParam(['nonsense'])).toBeNull();
  });

  it('trims and caps the search text', () => {
    expect(normalizeLogSearch('  boom ')).toBe('boom');
    expect(normalizeLogSearch('x'.repeat(500))).toHaveLength(LOG_SEARCH_MAX);
    expect(normalizeLogSearch(undefined)).toBe('');
  });

  it('builds the query: since for the first load, after for the tail', () => {
    expect(logsQuery({ since: '2026-12-17T10:00:00.000Z', level: ['error'], q: 'timeout' })).toBe(
      'limit=200&since=2026-12-17T10%3A00%3A00.000Z&level=error&q=timeout',
    );
    expect(logsQuery({ after: '42', since: '2026-12-17T10:00:00.000Z', level: ['warn', 'error'], q: ' a b ' })).toBe(
      'limit=200&after=42&level=warn%2Cerror&q=a+b',
    );
    expect(logsQuery({ invocationId: 'abc', limit: 50 })).toBe('limit=50&invocationId=abc');
  });

  it('compares ids as numbers without precision loss', () => {
    expect(compareLogIds('9', '10')).toBe(-1);
    expect(compareLogIds('9007199254740993', '9007199254740992')).toBe(1);
    expect(compareLogIds('5', '5')).toBe(0);
  });

  it('chooses the next cursor', () => {
    const line = (id: string) => ({ id, ts: 't', level: 'log' as const, message: 'm' });
    expect(nextAfterCursor({ items: [line('3')], nextAfter: '7' }, '2')).toBe('7');
    expect(nextAfterCursor({ items: [], nextAfter: null }, '2')).toBe('2');
    expect(nextAfterCursor({ items: [line('3'), line('11'), line('9')] }, null)).toBe('11');
    expect(nextAfterCursor({ items: [], nextAfter: null }, null)).toBeNull();
    // never moves backwards
    expect(nextAfterCursor({ items: [], nextAfter: '4' }, '10')).toBe('10');
  });
});

describe('schedule helpers', () => {
  it('knows real IANA zones', () => {
    expect(isKnownTimeZone('UTC')).toBe(true);
    expect(isKnownTimeZone('Europe/Berlin')).toBe(true);
    expect(isKnownTimeZone('Mars/Base')).toBe(false);
    expect(isKnownTimeZone('')).toBe(false);
    expect(isKnownTimeZone(' UTC')).toBe(false);
  });

  it('lists UTC first, once', () => {
    const z = timeZoneOptions();
    expect(z[0]).toBe('UTC');
    expect(z.filter((x) => x === 'UTC')).toHaveLength(1);
    expect(z.length).toBeGreaterThan(10);
  });

  it('describes a pending retry', () => {
    const fmt = (iso: string) => `<${iso}>`;
    expect(retryNote({ retryAt: null, attempt: 0, maxRetries: 2 }, fmt, schedules)).toBeNull();
    expect(retryNote({ retryAt: 'T', attempt: 1, maxRetries: 3 }, fmt, schedules)).toBe('retry at <T> (attempt 2 of 4)');
    expect(retryNote({ retryAt: 'T', attempt: 9, maxRetries: 3 }, fmt, schedules)).toBe('retry at <T> (attempt 4 of 4)');
  });

  it('shortens long error text', () => {
    expect(shortenText('a\n  b')).toBe('a b');
    expect(shortenText('x'.repeat(100), 10)).toBe(`${'x'.repeat(9)}…`);
  });

  it('has a tone for every status', () => {
    for (const s of ['ok', 'error', 'timeout', 'crashed', 'skipped', 'rejected', 'deferred'] as const) {
      expect(SCHEDULE_STATUS_TONE[s]).toBeTruthy();
    }
  });
});

describe('alert form validation', () => {
  it('parses an email list', () => {
    expect(parseEmailList('', problems)).toEqual({ emails: [], problem: null });
    expect(parseEmailList('A@x.com, b@x.com;a@x.com\nc@x.com', problems)).toEqual({ emails: ['a@x.com', 'b@x.com', 'c@x.com'], problem: null });
    expect(parseEmailList('nope', problems).problem).toMatch(/not a valid/);
    expect(parseEmailList('a@x.com b@x.com c@x.com d@x.com e@x.com f@x.com', problems).problem).toMatch(/at most 5/);
    expect(parseEmailList('a@x.com b@x.com c@x.com d@x.com e@x.com', problems).problem).toBeNull();
  });

  it('accepts only https webhook URLs', () => {
    expect(webhookUrlProblem('', problems)).toBeNull();
    expect(webhookUrlProblem('https://example.com/hook', problems)).toBeNull();
    expect(webhookUrlProblem('http://example.com/hook', problems)).toMatch(/https/);
    expect(webhookUrlProblem('example.com', problems)).toMatch(/full URL/);
    expect(webhookUrlProblem('https://user:pw@example.com/', problems)).toMatch(/user name/);
  });

  it('bounds the threshold and the minimum calls', () => {
    expect(thresholdProblem(1, problems)).toBeNull();
    expect(thresholdProblem(100, problems)).toBeNull();
    expect(thresholdProblem(0, problems)).not.toBeNull();
    expect(thresholdProblem(101, problems)).not.toBeNull();
    expect(thresholdProblem(2.5, problems)).not.toBeNull();
    expect(thresholdProblem(Number.NaN, problems)).not.toBeNull();
    expect(minCallsProblem(1, problems)).toBeNull();
    expect(minCallsProblem(10000, problems)).toBeNull();
    expect(minCallsProblem(10001, problems)).not.toBeNull();
    expect(minCallsProblem(0, problems)).not.toBeNull();
  });
});

describe('observability API paths', () => {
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

  it('sends the log filter and cursor', async () => {
    const f = stub({ items: [], dropped: 0, nextAfter: null });
    await api.functions.logs('p1', 'hello', { after: '9', level: ['error'], q: 'x' });
    expect(last(f).url).toMatch(/\/projects\/p1\/functions\/hello\/logs\?limit=200&after=9&level=error&q=x$/);
  });

  it('reads metrics for a range', async () => {
    const f = stub({});
    await api.functions.metrics('p1', 'my fn', '7d');
    expect(last(f).url).toMatch(/\/projects\/p1\/functions\/my%20fn\/metrics\?range=7d$/);
  });

  it('runs a schedule now and passes time zone and retries', async () => {
    const f = stub({ started: true, scheduleId: 's1' });
    await api.functions.schedules.run('p1', 'h', 's1');
    expect(last(f)).toMatchObject({ method: 'POST' });
    expect(last(f).url).toMatch(/\/functions\/h\/schedules\/s1\/run$/);
    await api.functions.schedules.create('p1', 'h', { cron: '0 9 * * *', timezone: 'Europe/Berlin', maxRetries: 2 });
    expect(last(f).body).toBe(JSON.stringify({ cron: '0 9 * * *', timezone: 'Europe/Berlin', maxRetries: 2 }));
  });

  it('calls the alert routes', async () => {
    const f = stub({});
    await api.functions.alerts.get('p1');
    expect(last(f).url).toMatch(/\/projects\/p1\/function-alerts$/);
    await api.functions.alerts.update('p1', { quota: false });
    expect(last(f)).toMatchObject({ method: 'PUT', body: JSON.stringify({ quota: false }) });
    await api.functions.alerts.rotateSecret('p1');
    expect(last(f).url).toMatch(/\/function-alerts\/rotate-secret$/);
    await api.functions.alerts.test('p1');
    expect(last(f)).toMatchObject({ method: 'POST' });
    expect(last(f).url).toMatch(/\/function-alerts\/test$/);
  });
});
