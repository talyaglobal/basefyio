'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { CapacityHistoryPoint } from '@/lib/capacity-types';
import { Panel, th, td } from '@/components/console/ui';
import { formatDate, formatNumber, uiLocale } from '@/lib/format';

/**
 * Runway: the projects the platform can hold against the projects it holds.
 * One axis, two series — the actual count is the point (accent), the capacity
 * the context (grey) — with a legend and a table twin.
 */
export function TrendChart({ history }: { history: CapacityHistoryPoint[] }) {
  const t = useTranslations('consoleCapacity.trend');
  const [table, setTable] = useState(false);
  const data = history.map((h) => ({
    ts: h.ts,
    label: new Date(h.ts).toLocaleDateString(uiLocale(), { month: 'short', day: 'numeric' }),
    capacity: h.maxProjects,
    capacityAllAwake: h.maxProjectsAllAwake,
    projects: h.currentProjects,
  }));

  return (
    <Panel
      title={t('title')}
      description={t('description')}
      actions={
        <button type="button" onClick={() => setTable((v) => !v)} className="rounded-md border px-2 py-1 text-xs hover:bg-accent">
          {table ? t('chart') : t('table')}
        </button>
      }
    >
      {data.length < 2 ? (
        <p className="text-sm text-muted-foreground">{t('empty')}</p>
      ) : table ? (
        <div className="max-h-72 overflow-auto">
          <table className="w-full whitespace-nowrap text-sm">
            <thead className="border-b bg-muted/40">
              <tr>
                <th className={th}>{t('when')}</th>
                <th className={th}>{t('projects')}</th>
                <th className={th}>{t('capacity')}</th>
                <th className={th}>{t('capacityAllAwake')}</th>
              </tr>
            </thead>
            <tbody>
              {data
                .slice()
                .reverse()
                .map((d) => (
                  <tr key={d.ts} className="border-b last:border-0">
                    <td className={td}>{formatDate(d.ts)}</td>
                    <td className={td}>{d.projects}</td>
                    <td className={td}>{d.capacity ?? '—'}</td>
                    <td className={td}>{d.capacityAllAwake ?? '—'}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      ) : (
        <>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={data} margin={{ top: 8, right: 16, bottom: 4, left: 0 }}>
                <CartesianGrid vertical={false} strokeWidth={1} className="stroke-border" strokeDasharray="0" />
                <XAxis dataKey="label" tickLine={false} axisLine={false} fontSize={12} minTickGap={32} />
                <YAxis tickLine={false} axisLine={false} fontSize={12} width={44} tickFormatter={formatNumber} />
                <Tooltip
                  cursor={{ stroke: 'hsl(var(--muted-foreground))', strokeWidth: 1 }}
                  contentStyle={{ fontSize: 12, borderRadius: 8 }}
                  formatter={(v) => formatNumber(Number(v))}
                  labelFormatter={(_, payload) => (payload?.[0]?.payload?.ts ? formatDate(payload[0].payload.ts) : '')}
                />
                <Line type="monotone" dataKey="capacity" name={t('capacity')} stroke="hsl(var(--muted-foreground))" strokeWidth={2} dot={false} connectNulls />
                <Line type="monotone" dataKey="projects" name={t('projects')} stroke="hsl(var(--primary))" strokeWidth={2} dot={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
          <ul className="mt-2 flex gap-4 text-xs text-muted-foreground" aria-label={t('legend')}>
            <li className="flex items-center gap-1.5">
              <span className="h-0.5 w-4 bg-primary" /> {t('projects')}
            </li>
            <li className="flex items-center gap-1.5">
              <span className="h-0.5 w-4 bg-muted-foreground" /> {t('legendCapacity')}
            </li>
          </ul>
        </>
      )}
    </Panel>
  );
}
