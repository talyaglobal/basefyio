'use client';

import { useState, type ReactNode } from 'react';
import dynamic from 'next/dynamic';
import * as TabsPrimitive from '@radix-ui/react-tabs';
import { useTranslations } from 'next-intl';
import { BarChart3, LineChart, Table2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { SectionHeader } from '@/components/ui/icon-tile';
import { Skeleton } from '@/components/ui/skeleton';
import { DataTable } from '@/components/ui/table';
import { useOrgNoun } from '@/lib/dashboard-context';
import {
  POINTS_FOR_A_CHART, USAGE_RANGES, firstMetric, formatChange, formatUsage, formatUsageShort, isSize, periodLabel, periodRange, shownMetrics, usagePoints,
  type UsageHistory, type UsageMetric, type UsageRange, type UsageSeries,
} from '@/lib/usage-history';
import type { Section } from '@/lib/use-section';
import { cn } from '@/lib/utils';

const CHART_HEIGHT = 220;
const loadChart = () => import('@/components/usage/usage-chart');
const UsageChart = dynamic(() => loadChart().then((m) => m.UsageChart), { ssr: false, loading: () => <div style={{ height: CHART_HEIGHT }} /> });
/** Called while the figures load, so the chart library arrives beside them. */
export const preloadUsageChart = () => void loadChart().catch(() => {});

/** Usage over time: each figure of the range is a tab that puts its days (or months) on the chart below. */
export function UsageOverTime({ section, onRetry, range, onRange, metric, onMetric, className }: {
  section: Section<UsageHistory>;
  onRetry: () => void;
  /** Null until the reader picks one: the API then chose the range that has figures. */
  range: UsageRange | null;
  onRange: (range: UsageRange) => void;
  metric: UsageMetric | null;
  onMetric: (metric: UsageMetric) => void;
  className?: string;
}) {
  const t = useTranslations('usageChart');
  const data = section.status === 'ready' ? section.data : null;
  const shown = data ? shownMetrics(data) : [];
  const current = data ? (metric && shown.includes(metric) ? metric : firstMetric(data)) : 'requests';
  const activeRange = range ?? data?.range ?? '';

  return (
    <section className={cn('min-w-0 rounded-md border bg-card [container-type:inline-size]', className)} aria-label={t('title')}>
      <SectionHeader
        className="px-5 pb-4 pt-5"
        icon={BarChart3}
        title={t('title')}
        description={data?.unit === 'month' || (!data && activeRange === '12m') ? t('perMonth') : t('perDay')}
        action={
          <div role="group" aria-label={t('rangeLabel')} className="max-w-full overflow-x-auto [scrollbar-width:none]">
            <div className="inline-flex gap-0.5 rounded-sm border bg-muted p-0.5">
              {USAGE_RANGES.map((r) => (
                <Button
                  key={r}
                  variant="ghost"
                  size="sm"
                  aria-pressed={activeRange === r}
                  onClick={() => onRange(r)}
                  className={cn('rounded-xs px-2.5 text-caption sm:h-control-xs', activeRange === r ? 'bg-background text-brand-text shadow-soft-sm' : 'text-muted-foreground')}
                >
                  {t(`range.${r}`)}
                </Button>
              ))}
            </div>
          </div>
        }
      />
      {section.status === 'failed' ? (
        <div className="flex flex-wrap items-center gap-3 border-t px-5 py-4 text-body-sm text-muted-foreground" role="status">
          {t('failed')}
          <Button variant="outline" size="sm" onClick={onRetry}>{t('retry')}</Button>
        </div>
      ) : !data ? (
        <LoadingBody label={t('loading')} />
      ) : (
        <TabsPrimitive.Root value={current} onValueChange={(v) => onMetric(v as UsageMetric)} className={cn('transition-opacity', section.status === 'ready' && section.refreshing && 'opacity-60')} aria-busy={section.status === 'ready' && section.refreshing}>
          <TabsPrimitive.List aria-label={t('metricLabel')} className={cn('grid grid-cols-2 border-y', shown.length === 5 ? 'wide:grid-cols-5' : 'wide:grid-cols-4')}>
            {shown.map((m, i) => (
              <TabsPrimitive.Trigger
                key={m}
                value={m}
                className={cn(
                  'group relative flex min-w-0 flex-col px-5 py-3 text-left transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
                  i % 2 === 1 && 'border-l', i > 1 && 'border-t wide:border-t-0', i > 0 && 'wide:border-l',
                  i === shown.length - 1 && i % 2 === 0 && 'col-span-2 wide:col-span-1',
                )}
              >
                <span className="block truncate text-caption text-muted-foreground group-data-[state=active]:text-brand-text">{t(`metric.${m}`)}</span>
                <span className="mt-0.5 block truncate text-title-sm tabular-nums text-foreground">{formatUsageShort(m, data.metrics[m].total)}</span>
                <Under metric={m} series={data.metrics[m]} unit={data.unit} />
                <span aria-hidden className="absolute inset-x-0 bottom-0 h-0.5 bg-transparent group-data-[state=active]:bg-brand" />
              </TabsPrimitive.Trigger>
            ))}
          </TabsPrimitive.List>
          <TabsPrimitive.Content value={current} className="focus-visible:outline-none" tabIndex={-1}>
            <Body data={data} metric={current} />
          </TabsPrimitive.Content>
        </TabsPrimitive.Root>
      )}
    </section>
  );
}

/** The small line under a figure: the change where it can be told, else what the figure is. */
function Under({ metric, series, unit }: { metric: UsageMetric; series: UsageSeries; unit: 'day' | 'month' }) {
  const t = useTranslations('usageChart');
  const text = series.total === null
    ? t('unknown')
    : series.change
      ? formatChange(series.change.percent)
      : isSize(metric)
        ? t('latest')
        : series.month !== null && (unit === 'month' || series.month !== series.total)
          ? t('month', { value: formatUsageShort(metric, series.month) })
          : '\u00a0';
  return <span className="block text-caption font-normal tabular-nums text-muted-foreground">{text}</span>;
}

function Body({ data, metric }: { data: UsageHistory; metric: UsageMetric }) {
  const t = useTranslations('usageChart');
  const { org } = useOrgNoun();
  const [table, setTable] = useState(false);
  const { unit, dailySince, hiddenOrganizations } = data;
  const series = data.metrics[metric];
  const points = usagePoints(data, metric);
  const known = points.filter((p) => p.value !== null).length;
  const nothing = !points.some((p) => p.value) && !series.month;
  const enough = known >= POINTS_FOR_A_CHART;
  const cut = unit === 'day' && dailySince !== null && dailySince > data.periods[0];
  const Icon = isSize(metric) ? LineChart : BarChart3;

  let compared: ReactNode = null;
  if (series.change) {
    const change = formatChange(series.change.percent);
    const { previousFrom, previousTo } = series.change;
    compared = isSize(metric)
      ? t('comparedSize', { change, date: unit === 'month' ? periodLabel(previousTo, 'month', 'long') : periodLabel(previousTo, 'day', 'long') })
      : t(unit === 'month' ? 'comparedMonths' : 'compared', { change, period: periodRange(previousFrom, previousTo, unit) });
  }

  return (
    <div className="p-5 pt-4">
      {nothing ? (
        <p className="flex items-center justify-center text-body-sm text-muted-foreground" style={{ height: CHART_HEIGHT }}>{t('none')}</p>
      ) : table || !enough ? (
        // In reach of the keyboard, which is how a list that scrolls is read without a mouse.
        <div className="overflow-y-auto rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" style={enough ? { height: CHART_HEIGHT } : undefined} tabIndex={enough ? 0 : undefined}>
          <DataTable caption={`${t('title')}: ${t(`metric.${metric}`)}`}>
            <thead className="border-b bg-muted/50 text-caption text-muted-foreground">
              <tr>
                <th scope="col" className="px-3 py-2 font-medium">{t(unit === 'month' ? 'monthColumn' : 'day')}</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">{t(`metric.${metric}`)}</th>
              </tr>
            </thead>
            <tbody>
              {[...points].reverse().map((p) => {
                const date = periodLabel(p.period, unit, 'long');
                return (
                  <tr key={p.period} className="border-b last:border-0">
                    <td className="px-3 py-1.5">{p.running && !isSize(metric) ? t('soFar', { date }) : date}</td>
                    <td className="px-3 py-1.5 text-right tabular-nums">{formatUsage(metric, p.value)}</td>
                  </tr>
                );
              })}
            </tbody>
          </DataTable>
        </div>
      ) : (
        <UsageChart points={points} metric={metric} unit={unit} height={CHART_HEIGHT} label={`${t('title')}: ${t(`metric.${metric}`)}`} />
      )}
      <div className="mt-3 flex min-h-7 flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <p className="min-w-0 flex-1 basis-60 text-caption font-normal text-muted-foreground">
          {[
            compared,
            cut && t('since', { date: periodLabel(dailySince, 'day', 'long') }),
            !enough && !nothing && t('few', { count: POINTS_FOR_A_CHART, unit }),
            hiddenOrganizations > 0 && t('hidden', { count: hiddenOrganizations, org }),
          ].filter(Boolean).join(' ')}
        </p>
        {enough && !nothing && (
          <Button variant="ghost" size="sm" className="h-control-xs shrink-0 px-2 text-caption text-muted-foreground" onClick={() => setTable((v) => !v)}>
            {table ? <Icon className="mr-1.5 size-3.5" aria-hidden /> : <Table2 className="mr-1.5 size-3.5" aria-hidden />}
            {t(table ? 'asChart' : 'asTable')}
          </Button>
        )}
      </div>
    </div>
  );
}

/** As tall as the figures and the chart that follow. */
function LoadingBody({ label }: { label: string }) {
  return (
    <div role="status" aria-busy="true">
      <span className="sr-only">{label}</span>
      <div className="grid grid-cols-2 border-y wide:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className={cn('flex h-[82px] flex-col gap-2 px-5 py-3', i % 2 === 1 && 'border-l', i > 1 && 'border-t wide:border-t-0', i > 0 && 'wide:border-l')}>
            <Skeleton className="h-3 w-16" /><Skeleton className="h-5 w-20" /><Skeleton className="h-3 w-12" />
          </div>
        ))}
      </div>
      <div className="p-5 pt-4">
        <Skeleton style={{ height: CHART_HEIGHT }} />
        <div className="mt-3 h-7" />
      </div>
    </div>
  );
}
