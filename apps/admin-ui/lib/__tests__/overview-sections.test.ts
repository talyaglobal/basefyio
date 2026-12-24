import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it } from 'vitest';
import { OverviewSections } from '../../components/overview/overview-insights';
import { failSection, startSection, type Section } from '../use-section';
import type { AttentionList, PlanUsage, UsageHistory, UsageMetric, UsageSeries } from '../usage-history';
import type { OverviewActivityItem } from '../types';
import home from '../../messages/en/home.json';
import usageChart from '../../messages/en/usageChart.json';
import usageMeter from '../../messages/en/usageMeter.json';

/** The Overview below its header, with an answer, a failure or nothing yet from each of its four requests. */
const DAYS = ['2026-12-20', '2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24'];
const series = (values: (number | null)[], over: Partial<UsageSeries> = {}): UsageSeries => {
  const total = values.reduce<number>((a, b) => a + (b ?? 0), 0);
  return { total, month: total, values, change: null, projects: [{ id: 'p1', name: 'storefront', total, values }], other: null, ...over };
};
const historyOf = (values: (number | null)[], over: Partial<UsageHistory> = {}): UsageHistory => ({
  range: '30d', unit: 'day', periods: DAYS, dailySince: '2026-01-01', hiddenOrganizations: 0,
  metrics: Object.fromEntries((['requests', 'traffic', 'database', 'storage', 'functions'] as UsageMetric[]).map((m) => [m, m === 'functions' ? series([0, 0, 0, 0, 0]) : series(values)])) as UsageHistory['metrics'],
  ...over,
});
const planOf = (used: number): PlanUsage => ({
  resetsAt: '2027-01-01T00:00:00.000Z', hiddenOrganizations: 0,
  organizations: [{ teamId: 't1', name: 'Acme', planName: 'Pro', items: [{ metric: 'api_requests', unit: 'count', used, limit: 1000 }] }],
});
const change: OverviewActivityItem = { id: 'a1', projectId: 'p1', projectName: 'storefront', kind: 'table.created', title: 'Table created: orders', createdAt: '2026-12-24T10:00:00Z', userId: 'u1', actorName: 'Mira' };
const ready = <T,>(data: T): Section<T> => ({ status: 'ready', data, refreshing: false });
const failed = failSection(Object.assign(new Error('x'), { status: 500 })) as Section<never>;
const denied = failSection(Object.assign(new Error('x'), { status: 403 })) as Section<never>;
const loading = startSection({ status: 'loading' }, false) as Section<never>;

const none: AttentionList = { items: [], total: 0 };
function render(over: { history?: Section<UsageHistory>; plan?: Section<PlanUsage>; attention?: Section<AttentionList>; activity?: Section<{ items: OverviewActivityItem[] }> } = {}) {
  const reload = () => {};
  const html = renderToStaticMarkup(
    React.createElement(NextIntlClientProvider, {
      locale: 'en',
      timeZone: 'UTC',
      messages: { home, usageChart, usageMeter },
      children: React.createElement(OverviewSections, {
        history: { ...(over.history ?? ready(historyOf([10, 20, 30, 40, 50]))), reload },
        plan: { ...(over.plan ?? ready(planOf(100))), reload },
        attention: { ...(over.attention ?? ready(none)), reload },
        activity: { ...(over.activity ?? ready({ items: [change] })), reload },
        range: null, onRange: () => {}, metric: null, onMetric: () => {},
      }),
    }),
  );
  return html.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ');
}
const PARTS = ['Busiest projects', 'Plan usage', 'Table created: orders', 'Nothing needs your attention.'];

describe('the Overview', () => {
  it('shows every part', () => {
    const text = render();
    for (const part of [...PARTS, 'storefront', '150', 'Jan 1, 2027']) expect(text).toContain(part);
    expect(text).not.toContain('did not load');
    expect(text).not.toContain('Functions');
  });

  it('one failing request costs its own part only', () => {
    const usage = render({ history: failed });
    expect(usage).toContain('Usage did not load. Try again');
    for (const part of PARTS.slice(1)) expect(usage).toContain(part);

    const plan = render({ plan: failed });
    expect(plan).toContain('Plan limits did not load.');
    expect(plan).toContain('Busiest projects');

    const activity = render({ activity: failed });
    expect(activity).toContain('Recent activity did not load.');
    expect(activity).toContain('Plan usage');

    // Never "nothing needs your attention" when nobody could look.
    const attention = render({ attention: failed });
    expect(attention).toContain('This check did not load.');
    expect(attention).not.toContain('Nothing needs your attention.');
  });

  it('a slow request holds nothing but its own part', () => {
    const text = render({ history: loading });
    expect(text).toContain('Loading usage');
    for (const part of PARTS.slice(1)) expect(text).toContain(part);
  });

  it('a role without usage sees the page without it, not an error', () => {
    const text = render({ history: denied, plan: denied });
    expect(text).toContain('Table created: orders');
    expect(text).toContain('Nothing needs your attention.');
    for (const gone of ['Busiest projects', 'Plan usage', 'did not load', 'Requests']) expect(text).not.toContain(gone);
  });

  it('first day: the figures there are, and since when, instead of an empty chart', () => {
    const text = render({ history: ready(historyOf([null, null, null, null, 214], { dailySince: '2026-12-24' })) });
    expect(text).toContain('Dec 24, 2026, so far 214');
    expect(text).toContain('Daily figures are kept since Dec 24, 2026. The chart appears once there are 3 days of figures.');
    expect(text).not.toContain('Show as table');
  });

  it('no usage at all is said in one line', () => {
    const text = render({ history: ready(historyOf([0, 0, 0, 0, 0])) });
    expect(text).toContain('Nothing in this period.');
  });

  it('lists a limit from 80% on and a problem with its project', () => {
    const text = render({
      plan: ready(planOf(850)),
      attention: ready({ items: [{ kind: 'backup_failed', projectId: 'p1', projectName: 'storefront', at: '2026-12-24T02:00:00Z' }], total: 1 }),
    });
    expect(text).toMatch(/The last automatic backup of storefront failed/);
    expect(text).toMatch(/API requests: Acme has used 85% of the limit/);
    // A limit is known even when the other check is not.
    expect(render({ plan: ready(planOf(1000)), attention: failed })).toMatch(/API requests: Acme has reached the limit.*This check did not load/);
  });
});

describe('a section between two answers', () => {
  const old: Section<number> = { status: 'ready', data: 1, refreshing: false };
  it('keeps the figures of the same subject and drops those of another', () => {
    expect(startSection(old, true)).toEqual({ status: 'ready', data: 1, refreshing: true });
    expect(startSection(old, false)).toEqual({ status: 'loading' });
    expect(startSection({ status: 'failed' }, true)).toEqual({ status: 'loading' });
    expect(startSection({ status: 'denied' }, true)).toEqual({ status: 'denied' });
  });
});
