'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { RefreshCw } from 'lucide-react';
import { Bar, CartesianGrid, ComposedChart, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { api } from '@/lib/api';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { StatStrip, StatTile } from '@/components/ui/stat-tile';
import { formatDateTime, formatNumber } from '@/lib/format';
import { errorText } from '@/lib/i18n/error-text';
import {
  METRICS_RANGES,
  bucketLabel,
  fillMetricsSeries,
  formatDuration,
  formatPct,
  metricsSummaryText,
  ratePct,
  type FunctionMetrics,
  type MetricsRange,
} from '@/lib/functions';

const REFRESH_MS = 60_000;

const COLOR_CALLS = 'hsl(var(--chart-1))';
const COLOR_ERRORS = 'hsl(var(--chart-5))';
const COLOR_P95 = 'hsl(var(--chart-3))';
const COLOR_COLD = 'hsl(var(--chart-4))';
const COLOR_CPU = 'hsl(var(--chart-2))';

const tooltipStyle = {
  contentStyle: { background: 'hsl(var(--card))', border: '1px solid hsl(var(--border))', borderRadius: 8, fontSize: 12 },
  labelStyle: { color: 'hsl(var(--foreground))', fontWeight: 600 },
  itemStyle: { color: 'hsl(var(--foreground))' },
};

/** Calls, failures, durations and cold starts of one function over the last hour up to 14 days. */
export function MetricsTab({ projectId, slug }: { projectId: string; slug: string }) {
  const t = useTranslations('functions.metrics');
  const tSummary = useTranslations('functions.metrics.summary');
  const tErrors = useTranslations('errors');
  const [range, setRange] = useState<MetricsRange>('24h');
  const [data, setData] = useState<FunctionMetrics | null>(null);
  const [error, setError] = useState<{ cause: unknown } | null>(null);
  const [loading, setLoading] = useState(true);
  const seq = useRef(0);

  const load = useCallback(
    async (quiet = false) => {
      const mine = ++seq.current;
      if (!quiet) setLoading(true);
      try {
        const res = await api.functions.metrics(projectId, slug, range);
        if (mine !== seq.current) return;
        setData(res);
        setError(null);
      } catch (e) {
        if (mine !== seq.current) return;
        setError({ cause: e });
      } finally {
        if (mine === seq.current) setLoading(false);
      }
    },
    [projectId, slug, range],
  );

  useEffect(() => {
    void load();
  }, [load]);

  // The last hour moves quickly, so it refreshes itself while this page is visible; longer ranges do not.
  useEffect(() => {
    if (range !== '1h') return;
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void load(true);
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [range, load]);

  const series = useMemo(
    () =>
      data
        ? fillMetricsSeries(data).map((p) => ({
            ...p,
            label: bucketLabel(p.t, data.range),
            ok: Math.max(0, p.calls - p.errors),
          }))
        : [],
    [data],
  );
  const summary = data ? metricsSummaryText(data, tSummary) : null;
  const totals = data?.totals;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center gap-3">
        <div role="group" aria-label={t('timeRange')} className="inline-flex gap-1">
          {METRICS_RANGES.map((r) => (
            <Button
              key={r}
              size="sm"
              variant={range === r ? 'default' : 'outline'}
              aria-pressed={range === r}
              onClick={() => setRange(r)}
            >
              {t(`range.${r}`)}
            </Button>
          ))}
        </div>
        <Button size="sm" variant="outline" onClick={() => void load()} disabled={loading}>
          <RefreshCw className={loading ? 'animate-spin' : undefined} aria-hidden /> {t('refresh')}
        </Button>
        <span className="text-sm text-muted-foreground" role="status">
          {range === '1h' ? `${t('refreshes')} ` : ''}
          {data ? `${t('updated', { time: formatDateTime(data.to) })} ` : ''}
          {t('retention')}
        </span>
      </div>

      {error && (
        <Alert variant="danger" title={t('loadFailed')} action={<Button size="sm" variant="outline" onClick={() => void load()}>{t('retry')}</Button>}>
          {errorText(error.cause, tErrors, { fallback: t('loadFailed') })}
        </Alert>
      )}

      {!data ? (
        !error && <Skeleton className="h-64 w-full" />
      ) : (
        <>
          <StatStrip min={170}>
            <StatTile label={t('calls')} value={formatNumber(totals!.calls)} delta={totals!.rejected > 0 ? t('rejected', { count: totals!.rejected }) : undefined} trend="flat" />
            <StatTile
              label={t('errorRate')}
              value={formatPct(ratePct(totals!.errors, totals!.calls))}
              delta={totals!.calls > 0 ? t('serverErrors', { rate: formatPct(ratePct(totals!.serverErrors, totals!.calls)) }) : undefined}
              trend={totals!.serverErrors > 0 ? 'worse' : 'flat'}
            />
            <StatTile label={t('p50')} value={formatDuration(totals!.p50Ms)} />
            <StatTile label={t('p95')} value={formatDuration(totals!.p95Ms)} />
            <StatTile label={t('coldStarts')} value={formatNumber(totals!.coldStarts)} />
            <StatTile label={t('avgCpu')} value={formatDuration(totals!.avgCpuMs)} />
          </StatStrip>

          {totals!.calls === 0 ? (
            <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">{t('noCalls')}</p>
          ) : (
            <div className="grid gap-4 lg:grid-cols-2">
              <ChartCard id="metrics-calls" title={t('callsAndErrors')} description={summary!.calls} wide>
                <ComposedChart data={series} margin={{ top: 4, right: 8, left: -12, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} className="stroke-border" />
                  <XAxis dataKey="label" tick={{ fontSize: 12 }} tickLine={false} minTickGap={24} />
                  <YAxis tick={{ fontSize: 12 }} allowDecimals={false} tickLine={false} axisLine={false} />
                  <Tooltip {...tooltipStyle} cursor={{ fill: 'hsl(var(--muted))', opacity: 0.4 }} />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                  <Bar dataKey="ok" name={t('succeeded')} stackId="calls" fill={COLOR_CALLS} isAnimationActive={false} />
                  <Bar dataKey="errors" name={t('failed')} stackId="calls" fill={COLOR_ERRORS} isAnimationActive={false} />
                </ComposedChart>
              </ChartCard>

              <ChartCard id="metrics-duration" title={t('duration')} description={summary!.duration}>
                <ComposedChart data={series} margin={{ top: 4, right: 8, left: -4, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} className="stroke-border" />
                  <XAxis dataKey="label" tick={{ fontSize: 12 }} tickLine={false} minTickGap={24} />
                  <YAxis tick={{ fontSize: 12 }} tickLine={false} axisLine={false} unit=" ms" />
                  <Tooltip {...tooltipStyle} formatter={(v) => formatDuration(typeof v === 'number' ? v : null)} />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                  <Line type="monotone" dataKey="p50Ms" name="p50" stroke={COLOR_CALLS} strokeWidth={2} dot={false} connectNulls isAnimationActive={false} />
                  <Line type="monotone" dataKey="p95Ms" name="p95" stroke={COLOR_P95} strokeWidth={2} dot={false} connectNulls isAnimationActive={false} />
                </ComposedChart>
              </ChartCard>

              <ChartCard id="metrics-cold" title={t('coldAndCpu')} description={summary!.cpu}>
                <ComposedChart data={series} margin={{ top: 4, right: 4, left: -12, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} className="stroke-border" />
                  <XAxis dataKey="label" tick={{ fontSize: 12 }} tickLine={false} minTickGap={24} />
                  <YAxis yAxisId="cold" tick={{ fontSize: 12 }} allowDecimals={false} tickLine={false} axisLine={false} />
                  <YAxis yAxisId="cpu" orientation="right" tick={{ fontSize: 12 }} tickLine={false} axisLine={false} unit=" ms" />
                  <Tooltip {...tooltipStyle} cursor={{ fill: 'hsl(var(--muted))', opacity: 0.4 }} />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                  <Bar yAxisId="cold" dataKey="coldStarts" name={t('coldStarts')} fill={COLOR_COLD} isAnimationActive={false} />
                  <Line yAxisId="cpu" type="monotone" dataKey="avgCpuMs" name={t('avgCpuMs')} stroke={COLOR_CPU} strokeWidth={2} dot={false} connectNulls isAnimationActive={false} />
                </ComposedChart>
              </ChartCard>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function ChartCard({
  id,
  title,
  description,
  wide,
  children,
}: {
  id: string;
  title: string;
  description: string;
  wide?: boolean;
  children: React.ReactElement;
}) {
  return (
    <section className={`rounded-lg border bg-card p-4 ${wide ? 'lg:col-span-2' : ''}`} aria-labelledby={`${id}-title`}>
      <h3 id={`${id}-title`} className="mb-3 font-medium">{title}</h3>
      <p className="sr-only">{description}</p>
      {/* The numbers are in the tiles and the text above; the drawing is a visual aid. */}
      <div className="h-56" aria-hidden>
        <ResponsiveContainer width="100%" height="100%">
          {children}
        </ResponsiveContainer>
      </div>
    </section>
  );
}
