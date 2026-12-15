// Data for the Overview charts: projects created per month and the status distribution.
// Colours are theme tokens: brand cobalt for active, the neutral slate for deactivated. Gold is
// never a status or chart colour (it is kept for the Feedback label alone).
import { endOfMonth, format, isWithinInterval, parseISO, startOfMonth, subMonths } from 'date-fns';

export interface ChartProject {
  status: string;
  createdAt: string;
}

/** The single colour of the monthly bars and of the "Active" status bar. */
export const BRAND_BAR = 'hsl(var(--primary))';
/** Deactivated projects: the blue-tinted neutral (slate) of the chart palette. */
export const NEUTRAL_BAR = 'hsl(var(--chart-6))';
export const DELETED_BAR = 'hsl(var(--chart-5))';

/** Projects created in each of the last `months` calendar months, oldest first, ending with `now`'s month. */
export function buildMonthlyData(projects: ChartProject[], months = 6, now: Date = new Date()) {
  return Array.from({ length: months }, (_, i) => {
    const d = subMonths(now, months - 1 - i);
    const start = startOfMonth(d);
    const end = endOfMonth(d);
    const count = projects.filter((p) => {
      const created = parseISO(p.createdAt);
      return isWithinInterval(created, { start, end });
    }).length;
    return { month: format(d, 'MMM'), key: format(d, 'yyyy-MM'), label: format(d, 'MMMM yyyy'), count };
  });
}

/** The projects created in one calendar month (`key` is the `yyyy-MM` of a monthly bar), newest first. */
export function projectsCreatedIn<T extends ChartProject>(projects: T[], key: string): T[] {
  return projects
    .filter((p) => format(parseISO(p.createdAt), 'yyyy-MM') === key)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export interface StatusBar {
  name: 'Active' | 'Deactivated' | 'Deleted';
  value: number;
  color: string;
  query: string;
}

/** The By Status bars. Empty statuses are left out. */
export function buildStatusData(projects: ChartProject[], deactivatedCount: number, deletedCount: number): StatusBar[] {
  const active = projects.filter((p) => p.status === 'ACTIVE').length;
  const paused = projects.filter((p) => p.status === 'PAUSED').length;
  // Paused projects are in the main list; legacy frozen rows are only in the separately
  // fetched deactivated count. Both open the same Deactivated page, so they are one slice:
  // the larger of the two counts, which never exceeds the total the cards show.
  const deactivated = Math.max(paused, deactivatedCount);
  const bars: StatusBar[] = [
    { name: 'Active', value: active, color: BRAND_BAR, query: 'status=ACTIVE' },
    { name: 'Deactivated', value: deactivated, color: NEUTRAL_BAR, query: 'view=deactivated' },
    { name: 'Deleted', value: deletedCount, color: DELETED_BAR, query: 'view=trash' },
  ];
  return bars.filter((d) => d.value > 0);
}

/** One short line comparing this month's new projects with last month's. */
export function monthTrend(thisMonth: number, lastMonth: number): string {
  if (thisMonth > lastMonth) return '↑ more than last month';
  if (thisMonth < lastMonth) return '↓ less than last month';
  return lastMonth > 0 ? 'Same as last month' : 'No projects last month';
}
