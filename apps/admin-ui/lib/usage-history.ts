/** The usage charts of the Overview and of a project: what the API answers, and how it is read. Pure, so it can be tested. */
import { formatBytes, formatNumber, uiLocale } from '@/lib/format';

export const USAGE_RANGES = ['7d', '30d', '90d', '12m'] as const;
export type UsageRange = (typeof USAGE_RANGES)[number];
export const USAGE_METRICS = ['requests', 'traffic', 'database', 'storage', 'functions'] as const;
export type UsageMetric = (typeof USAGE_METRICS)[number];

export interface UsageSeries {
  /** The sum of the range; for a size, its latest value. Null when nothing is known. */
  total: number | null;
  /** The running calendar month (UTC). */
  month: number | null;
  /** One value per period; null where there are no figures. */
  values: (number | null)[];
  /** Against the time before, only when that time has figures for every day of it. */
  change: { percent: number; from: string; to: string; previousFrom: string; previousTo: string } | null;
  projects: { id: string; name: string; total: number; values: (number | null)[] }[];
  other: number | null;
}

/** `GET /billing/usage-history` */
export interface UsageHistory {
  range: UsageRange;
  unit: 'day' | 'month';
  /** First day of each period, `YYYY-MM-DD` (UTC), oldest first. The last one is still running. */
  periods: string[];
  dailySince: string | null;
  metrics: Record<UsageMetric, UsageSeries>;
  hiddenOrganizations: number;
}

export type PlanMetric = 'api_requests' | 'bandwidth' | 'database' | 'storage' | 'mau' | 'projects' | 'members';
export interface PlanUsageItem {
  metric: PlanMetric;
  unit: 'count' | 'bytes';
  used: number;
  limit: number | null;
}
export interface PlanUsageOrganization {
  teamId: string;
  name: string;
  planName: string | null;
  items: PlanUsageItem[];
}

/** `GET /billing/plan-usage` */
export interface PlanUsage {
  resetsAt: string;
  organizations: PlanUsageOrganization[];
  hiddenOrganizations: number;
}

/** A size is what it was at the end of a period; everything else is counted over it. */
export const isSize = (m: UsageMetric) => m === 'database' || m === 'storage';
const inBytes = (m: UsageMetric) => m === 'traffic' || isSize(m);

export function formatUsage(metric: UsageMetric, value: number | null): string {
  if (value === null) return '—';
  return inBytes(metric) ? formatBytes(value) : formatNumber(value);
}

const compact = (n: number) => n.toLocaleString(uiLocale(), { notation: 'compact', maximumFractionDigits: 1 });

/** A figure with little room: "1.2M", "8.95 GB". */
export function formatUsageShort(metric: UsageMetric, value: number | null): string {
  if (value === null) return '—';
  return inBytes(metric) ? formatBytes(value) : value < 100_000 ? formatNumber(value) : compact(value);
}

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];

/** Round steps of an axis that starts at zero: 1, 2, 2.5 or 5 of a power of ten, and of a KB, MB or GB for sizes. */
export function axisTicks(metric: UsageMetric, max: number, count = 5): number[] {
  if (!(max > 0)) return [0, 1];
  const base = inBytes(metric) ? 1024 ** Math.min(Math.max(Math.floor(Math.log(max) / Math.log(1024)), 0), UNITS.length - 1) : 1;
  const raw = max / base / count;
  const power = 10 ** Math.floor(Math.log10(raw));
  let step = ([1, 2, 2.5, 5, 10].find((n) => n * power >= raw * 0.999) ?? 10) * power;
  // There is no half request and no half byte.
  if (base === 1) step = Math.max(1, Math.ceil(step));
  const ticks = [0];
  while (ticks[ticks.length - 1] < max) ticks.push(ticks.length * step * base);
  return ticks;
}

export function formatTick(metric: UsageMetric, value: number): string {
  if (value === 0) return '0';
  if (!inBytes(metric)) return compact(value);
  const i = Math.min(Math.floor(Math.log(value) / Math.log(1024) + 1e-9), UNITS.length - 1);
  return `${(value / 1024 ** i).toLocaleString(uiLocale(), { maximumFractionDigits: 2 })} ${UNITS[i]}`;
}

/** A period in the reader's language. The days are UTC days and are never moved to another zone. */
export function periodLabel(period: string, unit: 'day' | 'month', length: 'short' | 'long' = 'short'): string {
  const options: Intl.DateTimeFormatOptions =
    unit === 'month'
      ? length === 'long' ? { month: 'long', year: 'numeric' } : { month: 'short' }
      : length === 'long' ? { year: 'numeric', month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric' };
  return new Date(`${period}T00:00:00Z`).toLocaleDateString(uiLocale(), { ...options, timeZone: 'UTC' });
}

/** "Nov 25 – Dec 23, 2026": two UTC days, or the months they are in, joined the way the language does it. */
export function periodRange(from: string, to: string, unit: 'day' | 'month'): string {
  const options: Intl.DateTimeFormatOptions = { year: 'numeric', month: 'short', timeZone: 'UTC', ...(unit === 'day' ? { day: 'numeric' } : {}) };
  return new Intl.DateTimeFormat(uiLocale(), options).formatRange(new Date(`${from}T00:00:00Z`), new Date(`${to}T00:00:00Z`));
}

/** "+12%", "-3%": the sign says the direction, so no colour has to. Below 10% with one decimal. */
export function formatChange(percent: number): string {
  return (percent / 100).toLocaleString(uiLocale(), {
    style: 'percent',
    signDisplay: 'exceptZero',
    maximumFractionDigits: Math.abs(percent) < 10 ? 1 : 0,
  });
}

/** Functions are offered only where somebody uses them. */
export function shownMetrics(history: UsageHistory): UsageMetric[] {
  return USAGE_METRICS.filter((m) => {
    const s = history.metrics[m];
    return m !== 'functions' || !!s.total || !!s.month || s.values.some((v) => !!v);
  });
}

export interface UsagePoint {
  period: string;
  value: number | null;
  /** The period is not over yet. */
  running: boolean;
  /** What the busiest projects had in it, most first. */
  parts: { name: string; value: number }[];
  /** All other projects together. */
  rest: number;
}

const TOOLTIP_PROJECTS = 3;

/** The periods with figures. Those before the first known one are left out: nobody can say what happened in them. */
export function usagePoints(history: UsageHistory, metric: UsageMetric): UsagePoint[] {
  const { values, projects } = history.metrics[metric];
  const first = values.findIndex((v) => v !== null);
  if (first === -1) return [];
  return history.periods.slice(first).map((period, k) => {
    const i = first + k;
    const value = values[i];
    const parts = projects
      .map((p) => ({ name: p.name, value: p.values[i] ?? 0 }))
      .filter((p) => p.value > 0)
      .sort((a, b) => b.value - a.value)
      .slice(0, TOOLTIP_PROJECTS);
    const rest = parts.length > 0 && value !== null ? Math.max(0, value - parts.reduce((sum, p) => sum + p.value, 0)) : 0;
    return { period, value, running: i === history.periods.length - 1, parts, rest };
  });
}

/** One or two bars are figures, not a chart. */
export const POINTS_FOR_A_CHART = 3;

/** The metric to open with: what was used most plainly, requests unless there are none but something else has figures. */
export function firstMetric(history: UsageHistory): UsageMetric {
  const has = (m: UsageMetric) => !!history.metrics[m].total || !!history.metrics[m].month;
  return has('requests') ? 'requests' : (shownMetrics(history).find(has) ?? 'requests');
}

/** A small trend line from zero up to the highest value, as SVG paths: one per stretch without a gap. */
export function sparkline(values: (number | null)[], width: number, height: number): string[] {
  const max = Math.max(0, ...values.map((v) => v ?? 0));
  const first = values.findIndex((v) => v !== null);
  if (first === -1) return [];
  const known = values.slice(first);
  // One figure has no trend.
  if (known.filter((v) => v !== null).length < 2) return [];
  const x = (i: number) => 1 + (i / (known.length - 1)) * (width - 2);
  const y = (v: number) => (max === 0 ? height - 1 : height - 1 - (v / max) * (height - 2));
  const at = (i: number, v: number) => `${x(i).toFixed(1)} ${y(v).toFixed(1)}`;
  const paths: string[] = [];
  let open = false;
  known.forEach((v, i) => {
    if (v === null) { open = false; return; }
    // A line of no length: a round line end makes it a dot.
    if (!open) paths.push(`M${at(i, v)}h0`);
    else paths[paths.length - 1] += `L${at(i, v)}`;
    open = true;
  });
  return paths;
}

// ── Against the plan ─────────────────────────────────────────────────────

/** The limits a month of use runs into; the counts of projects and members are on the Usage page. */
const MONTH_METRICS: PlanMetric[] = ['api_requests', 'bandwidth', 'database', 'storage', 'mau'];
/** From this share on a limit is worth a word; the usage meters turn to a warning at the same one. */
export const NEAR_LIMIT = 80;

/** Whole percents, rounded down: 99.6% is not the limit yet. Null without a limit. */
export function percentUsed(item: PlanUsageItem): number | null {
  return item.limit === null || item.limit <= 0 ? null : Math.floor((item.used / item.limit) * 100);
}

export function monthItems(org: PlanUsageOrganization): PlanUsageItem[] {
  return MONTH_METRICS.flatMap((m) => org.items.filter((i) => i.metric === m));
}

/** The limit of an organization that is closest. */
export function closestLimit(org: PlanUsageOrganization): PlanUsageItem | null {
  return monthItems(org)
    .filter((i) => percentUsed(i) !== null)
    .reduce<PlanUsageItem | null>((best, i) => (best === null || i.used / i.limit! > best.used / best.limit! ? i : best), null);
}

/** Organizations with the fullest one first. */
export function byClosestLimit(organizations: PlanUsageOrganization[]): PlanUsageOrganization[] {
  const share = (o: PlanUsageOrganization) => {
    const i = closestLimit(o);
    return i ? i.used / i.limit! : -1;
  };
  return [...organizations].sort((a, b) => share(b) - share(a) || a.name.localeCompare(b.name));
}

export interface LimitNotice {
  teamId: string;
  name: string;
  metric: PlanMetric;
  percent: number;
}

/** Every limit at 80% or more, the fullest first. */
export function limitNotices(plan: PlanUsage | null): LimitNotice[] {
  return (plan?.organizations ?? [])
    .flatMap((o) => monthItems(o).map((i) => ({ teamId: o.teamId, name: o.name, metric: i.metric, percent: percentUsed(i) ?? 0 })))
    .filter((n) => n.percent >= NEAR_LIMIT)
    .sort((a, b) => b.percent - a.percent);
}

// ── The other lists of the Overview ──────────────────────────────────────

export type AttentionKind = 'setup_failed' | 'backup_failed' | 'backup_check_failed' | 'import_failed' | 'advisor_errors' | 'trash';

/** `GET /overview/attention` */
export interface AttentionList {
  items: { kind: AttentionKind; projectId: string; projectName: string; at: string; count?: number }[];
  total: number;
}

/** Where the reader can do something about it. */
export function attentionHref(kind: AttentionKind, projectId: string): string {
  const project = `/dashboard/projects/${projectId}`;
  switch (kind) {
    case 'setup_failed': return project;
    case 'backup_failed':
    case 'backup_check_failed': return `${project}/backup`;
    case 'import_failed': return `${project}/logs`;
    case 'advisor_errors': return `${project}/advisors`;
    case 'trash': return '/dashboard/projects?view=trash';
  }
}
