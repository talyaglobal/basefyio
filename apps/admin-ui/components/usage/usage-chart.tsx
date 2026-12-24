'use client';

import { useTranslations } from 'next-intl';
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { BRAND_BAR } from '@/lib/overview-charts';
import { axisTicks, formatTick, formatUsage, isSize, periodLabel, type UsageMetric, type UsagePoint } from '@/lib/usage-history';

const AXIS_TEXT = { fontSize: 12, fill: 'hsl(var(--muted-foreground))' };

/**
 * One series in the brand colour: bars for what is counted per period, a line for a size. In its own file, so the
 * chart library is not part of a page's first load. The arrow keys move the tooltip (accessibilityLayer).
 */
export function UsageChart({ points, metric, unit, height, label }: {
  points: UsagePoint[];
  metric: UsageMetric;
  unit: 'day' | 'month';
  height: number;
  /** What the chart is, for a screen reader. */
  label: string;
}) {
  const ticks = axisTicks(metric, Math.max(0, ...points.map((p) => p.value ?? 0)));
  const Chart = isSize(metric) ? AreaChart : BarChart;
  return (
    <ResponsiveContainer width="100%" height={height}>
      <Chart data={points} margin={{ top: 8, right: 4, left: 0, bottom: 0 }} aria-label={label}>
        <CartesianGrid vertical={false} className="stroke-border" />
        <XAxis
          dataKey="period"
          tickFormatter={(p: string) => periodLabel(p, unit)}
          tick={AXIS_TEXT}
          tickLine={false}
          axisLine={false}
          minTickGap={24}
        />
        <YAxis
          ticks={ticks}
          domain={[0, ticks[ticks.length - 1]]}
          tickFormatter={(v: number) => formatTick(metric, v)}
          tick={AXIS_TEXT}
          tickLine={false}
          axisLine={false}
          width="auto"
        />
        <Tooltip
          isAnimationActive={false}
          cursor={isSize(metric) ? { stroke: 'hsl(var(--border))' } : { fill: 'hsl(var(--muted))', opacity: 0.6 }}
          content={({ active, payload }) => {
            const point = active ? (payload?.[0]?.payload as UsagePoint | undefined) : undefined;
            return point ? <PointCard point={point} metric={metric} unit={unit} /> : null;
          }}
        />
        {isSize(metric) ? (
          <Area dataKey="value" type="monotone" stroke={BRAND_BAR} strokeWidth={2} fill={BRAND_BAR} fillOpacity={0.1} dot={false} activeDot={{ r: 4 }} isAnimationActive={false} />
        ) : (
          <Bar dataKey="value" fill={BRAND_BAR} radius={[4, 4, 0, 0]} maxBarSize={24} isAnimationActive={false}>
            {/* The running day or month is lighter: it is not over, so its bar is still growing. */}
            {points.map((p) => <Cell key={p.period} fill={BRAND_BAR} fillOpacity={p.running ? 0.5 : 1} />)}
          </Bar>
        )}
      </Chart>
    </ResponsiveContainer>
  );
}

function PointCard({ point, metric, unit }: { point: UsagePoint; metric: UsageMetric; unit: 'day' | 'month' }) {
  const t = useTranslations('usageChart');
  const date = periodLabel(point.period, unit, 'long');
  return (
    <div className="max-w-[16rem] rounded-md border bg-popover px-3 py-2 text-popover-foreground shadow-float">
      <p className="text-caption text-muted-foreground">{point.running && !isSize(metric) ? t('soFar', { date }) : date}</p>
      <p className="text-body-sm font-semibold tabular-nums">{formatUsage(metric, point.value)}</p>
      {point.parts.length > 0 && (
        <dl className="mt-1.5 space-y-0.5 border-t pt-1.5 text-caption font-normal">
          {point.parts.map((p, i) => <Part key={i} name={p.name} value={formatUsage(metric, p.value)} />)}
          {point.rest > 0 && <Part name={t('others')} value={formatUsage(metric, point.rest)} />}
        </dl>
      )}
    </div>
  );
}

function Part({ name, value }: { name: string; value: string }) {
  return (
    <div className="flex justify-between gap-4">
      <dt className="min-w-0 truncate text-muted-foreground">{name}</dt>
      <dd className="shrink-0 tabular-nums">{value}</dd>
    </div>
  );
}
