'use client';

import { BarChart, Bar, Cell, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
import { BRAND_BAR, type buildMonthlyData, type buildStatusData } from '@/lib/overview-charts';

/** The Overview's two charts, in their own file so the chart library is not part of the page's first load. */
export function MonthlyProjectsChart({ data, selectedMonth, onSelect }: {
  data: ReturnType<typeof buildMonthlyData>;
  selectedMonth: string | null;
  onSelect: (monthKey: string) => void;
}) {
  return (
    <ResponsiveContainer width="100%" height={200}>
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
        <CartesianGrid strokeDasharray="3 3" vertical={false} className="stroke-border" />
        <XAxis dataKey="month" tick={{ fontSize: 12 }} tickLine={false} className="text-muted-foreground" />
        <YAxis tick={{ fontSize: 12 }} allowDecimals={false} tickLine={false} axisLine={false} className="text-muted-foreground" />
        <Tooltip
          contentStyle={{ background: 'hsl(var(--card))', border: '1px solid hsl(var(--border))', borderRadius: 8 }}
          labelStyle={{ color: 'hsl(var(--foreground))', fontWeight: 600 }}
          itemStyle={{ color: 'hsl(var(--foreground))' }}
          cursor={{ fill: 'hsl(var(--muted))', opacity: 0.4 }}
        />
        <Bar
          dataKey="count"
          name="Projects"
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
  data: ReturnType<typeof buildStatusData>;
  /** The projects page query of the clicked status. */
  onSelect: (query: string) => void;
}) {
  return (
    <ResponsiveContainer width="100%" height={200}>
      <BarChart
        data={data}
        margin={{ top: 4, right: 4, left: -20, bottom: 0 }}
        className="cursor-pointer"
        onClick={(state: any) => {
          const bar = data[Number(state?.activeIndex)];
          if (bar) onSelect(bar.query);
        }}
      >
        <CartesianGrid strokeDasharray="3 3" className="stroke-border" />
        <XAxis dataKey="name" tick={{ fontSize: 12 }} />
        <YAxis tick={{ fontSize: 12 }} allowDecimals={false} />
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
          name="Projects"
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
