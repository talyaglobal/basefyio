import { describe, expect, it } from 'vitest';
import {
  attentionHref, axisTicks, byClosestLimit, closestLimit, firstMetric, formatChange, formatTick, formatUsage, formatUsageShort, limitNotices, percentUsed,
  periodLabel, periodRange, shownMetrics, sparkline, usagePoints,
  type PlanUsageItem, type PlanUsageOrganization, type UsageHistory, type UsageMetric, type UsageSeries,
} from '../usage-history';

const GB = 1024 ** 3;
const series = (over: Partial<UsageSeries> = {}): UsageSeries => ({ total: 0, month: 0, values: [0, 0, 0], change: null, projects: [], other: null, ...over });
const history = (metrics: Partial<Record<UsageMetric, UsageSeries>> = {}): UsageHistory => ({
  range: '7d',
  unit: 'day',
  periods: ['2026-12-22', '2026-12-23', '2026-12-24'],
  dailySince: '2026-12-23',
  hiddenOrganizations: 0,
  metrics: { requests: series(), traffic: series(), database: series(), storage: series(), functions: series(), ...metrics },
});

describe('usagePoints', () => {
  it('leaves out the days before the first figure and marks the one that is not over', () => {
    const points = usagePoints(history({ requests: series({ values: [null, 0, 7] }) }), 'requests');
    expect(points.map((p) => [p.period, p.value, p.running])).toEqual([['2026-12-23', 0, false], ['2026-12-24', 7, true]]);
  });

  it('has nothing to draw without a figure', () => {
    expect(usagePoints(history({ requests: series({ values: [null, null, null] }) }), 'requests')).toEqual([]);
  });

  it('keeps a gap a gap, never a zero', () => {
    expect(usagePoints(history({ database: series({ values: [5, null, 6] }) }), 'database').map((p) => p.value)).toEqual([5, null, 6]);
  });

  it('names the projects of a day, the busiest of that day first, and adds up the rest', () => {
    const project = (name: string, day: number) => ({ id: name, name, total: day, values: [null, null, day] });
    const h = history({ requests: series({ values: [0, 0, 100], projects: [project('a', 10), project('b', 40), project('c', 0), project('d', 20), project('e', 15)] }) });
    const last = usagePoints(h, 'requests')[2];
    expect(last.parts).toEqual([{ name: 'b', value: 40 }, { name: 'd', value: 20 }, { name: 'e', value: 15 }]);
    expect(last.rest).toBe(25);
  });
});

describe('what the chart offers', () => {
  it('shows Functions only where they are used', () => {
    expect(shownMetrics(history())).not.toContain('functions');
    expect(shownMetrics(history({ functions: series({ total: 3 }) }))).toContain('functions');
  });

  it('opens with requests, or with what has figures when there are no requests', () => {
    expect(firstMetric(history())).toBe('requests');
    expect(firstMetric(history({ database: series({ total: 9 }) }))).toBe('database');
    expect(firstMetric(history({ requests: series({ total: 1 }), database: series({ total: 9 }) }))).toBe('requests');
  });
});

describe('figures', () => {
  it('writes sizes as sizes and counts as counts; nothing known is a dash, not a zero', () => {
    expect(formatUsage('requests', 1234567)).toBe('1,234,567');
    expect(formatUsageShort('requests', 1234567)).toBe('1.2M');
    expect(formatUsageShort('requests', 12345)).toBe('12,345');
    expect(formatUsage('database', 2.5 * GB)).toBe('2.50 GB');
    expect(formatUsage('storage', null)).toBe('—');
    expect(formatUsage('requests', 0)).toBe('0');
  });

  it('gives the axis round steps that reach past the highest value', () => {
    expect(axisTicks('requests', 101_998)).toEqual([0, 25_000, 50_000, 75_000, 100_000, 125_000]);
    expect(axisTicks('requests', 3)).toEqual([0, 1, 2, 3]);
    expect(axisTicks('requests', 0)).toEqual([0, 1]);
    expect(axisTicks('database', 11.9 * GB).map((v) => formatTick('database', v))).toEqual(['0', '2.5 GB', '5 GB', '7.5 GB', '10 GB', '12.5 GB']);
    for (const max of [1, 7, 99, 1023, 1024, 5e6, 3.3e9, 8e13]) {
      for (const m of ['requests', 'traffic'] as const) {
        const ticks = axisTicks(m, max);
        expect(ticks[ticks.length - 1]).toBeGreaterThanOrEqual(max);
        expect(ticks.length).toBeLessThanOrEqual(7);
        if (m === 'requests') expect(ticks.every((t) => Number.isInteger(t))).toBe(true);
      }
    }
  });

  it('writes UTC days as they are, wherever the reader is', () => {
    expect(periodLabel('2026-12-01', 'day')).toBe('Dec 1');
    expect(periodLabel('2026-12-01', 'day', 'long')).toBe('Dec 1, 2026');
    expect(periodLabel('2026-12-01', 'month', 'long')).toBe('December 2026');
    expect(periodRange('2026-10-27', '2026-11-24', 'day').replace(/\s/g, ' ')).toBe('Oct 27 – Nov 24, 2026');
    expect(formatChange(12.4)).toBe('+12%');
    expect(formatChange(-3.4)).toBe('-3.4%');
    expect(formatChange(0)).toBe('0%');
  });

  it('draws a trend with its gaps, and none from a single figure', () => {
    expect(sparkline([null, null, 4], 96, 24)).toEqual([]);
    expect(sparkline([], 96, 24)).toEqual([]);
    expect(sparkline([0, 10], 96, 24)).toEqual(['M1.0 23.0h0L95.0 1.0']);
    expect(sparkline([1, 2, null, 3], 96, 24)).toHaveLength(2);
    expect(sparkline([0, 0], 96, 24).join('')).not.toContain('NaN');
  });
});

describe('against the plan', () => {
  const item = (metric: PlanUsageItem['metric'], used: number, limit: number | null): PlanUsageItem => ({ metric, unit: 'count', used, limit });
  const org = (name: string, items: PlanUsageItem[]): PlanUsageOrganization => ({ teamId: name, name, planName: 'Free', items });

  it('never rounds up to a limit that is not reached, and has no share without a limit', () => {
    expect(percentUsed(item('mau', 996, 1000))).toBe(99);
    expect(percentUsed(item('mau', 1000, 1000))).toBe(100);
    expect(percentUsed(item('mau', 5, null))).toBeNull();
  });

  it('speaks up from 80%, the fullest first, and not about a full number of projects or members', () => {
    const plan = {
      resetsAt: '2027-01-01T00:00:00Z',
      hiddenOrganizations: 0,
      organizations: [
        org('a', [item('api_requests', 79, 100), item('database', 81, 100), item('projects', 2, 2), item('members', 1, 1)]),
        org('b', [item('bandwidth', 130, 100), item('storage', 1, null)]),
      ],
    };
    expect(limitNotices(plan).map((n) => [n.name, n.metric, n.percent])).toEqual([['b', 'bandwidth', 130], ['a', 'database', 81]]);
    expect(limitNotices(null)).toEqual([]);
    expect(byClosestLimit(plan.organizations).map((o) => o.name)).toEqual(['b', 'a']);
    expect(closestLimit(org('c', [item('storage', 1, null)]))).toBeNull();
  });
});

it('sends the reader to the page where the problem is solved', () => {
  expect(attentionHref('backup_failed', 'p')).toBe('/dashboard/projects/p/backup');
  expect(attentionHref('advisor_errors', 'p')).toBe('/dashboard/projects/p/advisors');
  expect(attentionHref('import_failed', 'p')).toBe('/dashboard/projects/p/logs');
  expect(attentionHref('setup_failed', 'p')).toBe('/dashboard/projects/p');
  expect(attentionHref('trash', 'p')).toBe('/dashboard/projects?view=trash');
});
