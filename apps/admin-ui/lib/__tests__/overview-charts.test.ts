import { describe, expect, it } from 'vitest';
import { BRAND_BAR, NEUTRAL_BAR, buildMonthlyData, buildStatusData, monthTrend, projectsCreatedIn } from '../overview-charts';

const NOW = new Date(2026, 11, 15, 12); // 15 Dec 2026, local time

describe('buildMonthlyData', () => {
  it('counts projects per calendar month, oldest first, ending with the current month', () => {
    const projects = [
      { status: 'ACTIVE', createdAt: new Date(2026, 11, 1).toISOString() },
      { status: 'ACTIVE', createdAt: new Date(2026, 11, 14).toISOString() },
      { status: 'PAUSED', createdAt: new Date(2026, 10, 30).toISOString() },
      { status: 'ACTIVE', createdAt: new Date(2026, 6, 31).toISOString() }, // July: outside six months
    ];
    const data = buildMonthlyData(projects, 6, NOW);
    expect(data.map((d) => d.month)).toEqual(['Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']);
    expect(data.map((d) => d.count)).toEqual([1, 0, 0, 0, 1, 2]);
  });

  it('returns zero months when there are no projects', () => {
    expect(buildMonthlyData([], 3, NOW)).toEqual([
      { month: 'Oct', key: '2026-10', label: 'October 2026', count: 0 },
      { month: 'Nov', key: '2026-11', label: 'November 2026', count: 0 },
      { month: 'Dec', key: '2026-12', label: 'December 2026', count: 0 },
    ]);
  });
});

describe('buildStatusData', () => {
  it('colours active with the brand and deactivated with the neutral, never gold', () => {
    const bars = buildStatusData(
      [{ status: 'ACTIVE', createdAt: '' }, { status: 'ACTIVE', createdAt: '' }, { status: 'PAUSED', createdAt: '' }],
      0,
      1,
    );
    expect(bars.map((b) => [b.name, b.value])).toEqual([['Active', 2], ['Deactivated', 1], ['Deleted', 1]]);
    expect(bars[0].color).toBe(BRAND_BAR);
    expect(bars[1].color).toBe(NEUTRAL_BAR);
    for (const b of bars) expect(b.color).not.toMatch(/gold|chart-3|warning/);
  });

  it('uses the larger deactivated count and drops empty statuses', () => {
    const bars = buildStatusData([{ status: 'PAUSED', createdAt: '' }], 3, 0);
    expect(bars).toEqual([{ name: 'Deactivated', value: 3, color: NEUTRAL_BAR, query: 'view=deactivated' }]);
  });
});

describe('monthTrend', () => {
  it('compares this month with last month', () => {
    expect(monthTrend(3, 1)).toBe('↑ more than last month');
    expect(monthTrend(0, 2)).toBe('↓ less than last month');
    expect(monthTrend(2, 2)).toBe('Same as last month');
    expect(monthTrend(0, 0)).toBe('No projects last month');
  });
});

describe('projectsCreatedIn', () => {
  it('lists the projects of one month, newest first', () => {
    const list = [
      { id: 'a', status: 'ACTIVE', createdAt: '2026-10-03T10:00:00Z' },
      { id: 'b', status: 'ACTIVE', createdAt: '2026-10-20T10:00:00Z' },
      { id: 'c', status: 'ACTIVE', createdAt: '2026-11-02T10:00:00Z' },
    ];
    expect(projectsCreatedIn(list, '2026-10').map((p) => p.id)).toEqual(['b', 'a']);
    expect(projectsCreatedIn(list, '2026-09')).toEqual([]);
  });
});
