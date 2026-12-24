'use client';

import { useTranslations } from 'next-intl';
import { BarChart, Bar, Cell, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
import { BRAND_BAR, type StatusBar, type buildMonthlyData } from '@/lib/overview-charts';

const AXIS_TEXT = { fontSize: 12, fill: 'hsl(var(--muted-foreground))' };

/** The Overview's two charts, in their own file so the chart library is not part of the page's first load. */
export function MonthlyProjectsChart({ data, selectedMonth, onSelect }: {
  data: ReturnType<typeof buildMonthlyData>;
  selectedMonth: string | null;
  onSelect: (monthKey: string) => void;
}) {
  const t = useTranslations('home.creation');
  return (
    <ResponsiveContainer width="100%" height={160}>
      <BarChart
        data={data}
        margin={{ top: 4, right: 4, left: -20, bottom: 0 }}
        className="cursor-pointer"
        // The whole column answers, not only the bar: a short bar has little to aim at.
        onClick={(state: any) => {
          const bar = data[Number(state?.activeIndex)];
          if (bar) onSelect(bar.key);
        }}
      >
        <CartesianGrid vertical={false} className="stroke-border" />
        <XAxis dataKey="month" tick={AXIS_TEXT} tickLine={false} />
        <YAxis tick={AXIS_TEXT} allowDecimals={false} tickLine={false} axisLine={false} />
        <Tooltip
          contentStyle={{ background: 'hsl(var(--card))', border: '1px solid hsl(var(--border))', borderRadius: 8 }}
          labelStyle={{ color: 'hsl(var(--foreground))', fontWeight: 600 }}
          itemStyle={{ color: 'hsl(var(--foreground))' }}
          cursor={{ fill: 'hsl(var(--muted))', opacity: 0.4 }}
        />
        <Bar
          dataKey="count"
          name={t('projects')}
          fill={BRAND_BAR}
          radius={[4, 4, 0, 0]}
          maxBarSize={40}
        >
          {data.map((m) => (
            <Cell key={m.key} fill={BRAND_BAR} fillOpacity={selectedMonth && selectedMonth !== m.key ? 0.35 : 1} />
          ))}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}

export function ProjectStatusChart({ data, onSelect }: {
  /** `name` is the word under the bar. */
  data: Array<StatusBar & { name: string }>;
  /** The projects page query of the clicked status. */
  onSelect: (query: string) => void;
}) {
  const t = useTranslations('home.status');
  return (
    <ResponsiveContainer width="100%" height={160}>
      <BarChart
        data={data}
        margin={{ top: 4, right: 4, left: -20, bottom: 0 }}
        className="cursor-pointer"
        onClick={(state: any) => {
          const bar = data[Number(state?.activeIndex)];
          if (bar) onSelect(bar.query);
        }}
      >
        <CartesianGrid vertical={false} className="stroke-border" />
        <XAxis dataKey="name" tick={AXIS_TEXT} tickLine={false} />
        <YAxis tick={AXIS_TEXT} allowDecimals={false} tickLine={false} axisLine={false} />
        <Tooltip
          contentStyle={{ background: 'hsl(var(--card))', border: '1px solid hsl(var(--border))', borderRadius: 8 }}
          labelStyle={{ color: 'hsl(var(--foreground))', fontWeight: 600 }}
          itemStyle={{ color: 'hsl(var(--foreground))' }}
          cursor={{ fill: 'hsl(var(--muted))', opacity: 0.4 }}
        />
        <Bar
          dataKey="value"
          maxBarSize={56}
          minPointSize={4}
          name={t('projects')}
          radius={[4, 4, 0, 0]}
        >
          {data.map((entry, i) => (
            <Cell key={i} fill={entry.color} />
          ))}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}
