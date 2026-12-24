'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Box, Database, DollarSign, HardDrive, RefreshCw, Users } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { api } from '@/lib/api';
import { errorText } from '@/lib/i18n/error-text';
import { formatDate, formatNumber } from '@/lib/format';
import { monthName, useTimeAgo } from '@/components/console/console-time';
import type { ConsoleOverview, ConsolePlanMix, ConsoleTopProject, StorageCategory } from '@/lib/console-types';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { formatBytes, formatCount, formatUsd } from '@/components/console/format';
import { ErrorState, RefreshFailed, PageHeader, Panel, Spinner, StatCard, StatusBadge, td, tdRight, th, thRight } from '@/components/console/ui';
import { DiskPanel } from '@/components/console/disk-panel';
import { hasInternal } from '@/lib/internal-teams';

const CATEGORY_COLORS: Record<StorageCategory, string> = {
  project: 'bg-primary',
  deleted_project: 'bg-amber-500',
  backups: 'bg-violet-500',
  platform: 'bg-sky-500',
  orphan: 'bg-red-500',
};

// The legend and the bar, in this order.
const CATEGORIES = Object.keys(CATEGORY_COLORS) as StorageCategory[];

export default function ConsoleOverviewPage() {
  const t = useTranslations('consoleHome');
  const tErrors = useTranslations('errors');
  const timeAgo = useTimeAgo();
  const [data, setData] = useState<ConsoleOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [openPlan, setOpenPlan] = useState<ConsolePlanMix | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await api.console.overview());
    } catch (err) {
      setError(errorText(err, tErrors, { fallback: t('loadFailed') }));
    } finally {
      setLoading(false);
    }
  }, [t, tErrors]);

  useEffect(() => {
    load();
  }, [load]);

  if (loading && !data) return <Spinner />;
  if (error && !data) return <ErrorState message={error} onRetry={load} />;
  if (!data) return <Spinner />;

  const { counts, money, footprint } = data;
  const storage = footprint.storage;
  const margin = money.marginVsBillUsd;

  return (
    <>
      <PageHeader
        title={t('title')}
        description={t('description', { month: monthName(data.period.start), days: data.period.daysLeft, updated: timeAgo(data.generatedAt) })}
        actions={
          <Button variant="outline" size="sm" onClick={load} disabled={loading}>
            <RefreshCw className={`mr-2 h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            {t('refresh')}
          </Button>
        }
      />

      <RefreshFailed message={error} onRetry={() => void load()} />

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label={t('stats.mrr.label')}
          icon={DollarSign}
          value={formatUsd(money.mrrUsd)}
          hint={[
            t('stats.mrr.hint', { paying: counts.payingTeams, teams: counts.teams }),
            counts.pastDueTeams
              ? money.pastDueMrrUsd
                ? t('stats.mrr.pastDueWithAmount', { count: counts.pastDueTeams, amount: formatUsd(money.pastDueMrrUsd) })
                : t('stats.mrr.pastDue', { count: counts.pastDueTeams })
              : null,
            t('stats.mrr.billedNote'),
          ]
            .filter(Boolean)
            .join(' · ')}
        />
        <StatCard
          label={t('stats.bill.label')}
          value={formatUsd(money.actualMonthlyBillUsd)}
          hint={t('stats.bill.hint', { amount: formatUsd(money.allocatedRawUsd) })}
        />
        <StatCard
          label={t('stats.margin.label')}
          value={formatUsd(margin)}
          tone={margin >= 0 ? 'good' : 'bad'}
          hint={t('stats.margin.hint')}
        />
        <StatCard
          label={t('stats.priced.label')}
          value={formatUsd(money.allocatedPricedUsd)}
          hint={t('stats.priced.hint', { markup: money.markup })}
        />
        <StatCard
          label={t('stats.users.label')}
          icon={Users}
          value={formatCount(counts.users)}
          hint={t('stats.users.hint', { recent: counts.usersLast30d, active: counts.activeUsersLast30d })}
        />
        <StatCard
          label={t('stats.projects.label')}
          icon={Box}
          value={formatCount(counts.projects.active)}
          hint={t('stats.projects.hint', {
            // PAUSED and the older DEACTIVATED are one state with one name.
            deactivated: counts.projects.paused + counts.projects.deactivated,
            deleted: counts.projects.deleted,
            gone: counts.projects.permanentlyDeleted ?? 0,
          })}
        />
        <StatCard
          label={t('stats.databases.label')}
          icon={Database}
          value={formatBytes(footprint.dbBytes)}
          hint={t('stats.databases.hint', { requests: formatCount(footprint.apiRequestsMonth) })}
        />
        <StatCard
          label={t('stats.storage.label')}
          icon={HardDrive}
          value={formatBytes(storage.totalBytes || footprint.projectStorageBytes)}
          hint={t('stats.storage.hint', {
            bucketCount: storage.bucketCount,
            buckets: formatCount(storage.bucketCount),
            live: formatBytes(storage.byCategory.project),
            deleted: formatBytes(storage.byCategory.deleted_project),
            backups: formatBytes(storage.byCategory.backups),
            platform: formatBytes(storage.byCategory.platform),
            orphan: formatBytes(storage.byCategory.orphan),
            egress: formatBytes(footprint.bandwidthMonthBytes),
          })}
        />
      </div>

      {hasInternal(data.internal) && data.internal && (
        <p className="mt-2 text-xs text-muted-foreground" data-testid="overview-internal-line">
          {t('internalLine', {
            teams: data.internal.teams,
            projects: data.internal.projects,
            hasSubscriptions: (data.internal.payingSubscriptions ?? 0) > 0 ? 'yes' : 'no',
            subscriptions: data.internal.payingSubscriptions ?? 0,
          })}
        </p>
      )}

      <div className="mt-4">
        <DiskPanel initial={data.disk?.filesystems} />
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-5">
        <Panel
          className="lg:col-span-3"
          title={t('growth.title')}
          description={t('growth.description')}
        >
          <div className="h-56">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data.months.map((m) => ({ ...m, label: monthName(m.month) }))} barGap={2}>
                <CartesianGrid vertical={false} strokeDasharray="3 3" className="stroke-border" />
                <XAxis dataKey="label" tickLine={false} axisLine={false} fontSize={12} />
                <YAxis tickFormatter={formatNumber} allowDecimals={false} tickLine={false} axisLine={false} fontSize={12} width={32} />
                <Tooltip cursor={{ fillOpacity: 0.06 }} formatter={(v) => formatNumber(Number(v))} />
                <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 12 }} />
                <Bar dataKey="signups" name={t('growth.newUsers')} fill="hsl(var(--primary))" radius={[3, 3, 0, 0]} />
                <Bar dataKey="projects" name={t('growth.newProjects')} fill="hsl(var(--muted-foreground))" radius={[3, 3, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Panel>

        <Panel
          className="lg:col-span-2"
          title={t('fileStorage.title')}
          description={storage.measuredAt ? t('fileStorage.measured', { when: timeAgo(storage.measuredAt) }) : t('fileStorage.notMeasured')}
          actions={
            <Link href="/console/storage" className="text-xs font-medium text-primary hover:underline">
              {t('fileStorage.bucketsLink')}
            </Link>
          }
        >
          {storage.totalBytes > 0 ? (
            <>
              <div className="flex h-2.5 overflow-hidden rounded-full bg-muted">
                {CATEGORIES.map((c) => (
                  <div
                    key={c}
                    className={CATEGORY_COLORS[c]}
                    style={{ width: `${(storage.byCategory[c] / storage.totalBytes) * 100}%` }}
                  />
                ))}
              </div>
              <ul className="mt-4 space-y-2 text-sm">
                {CATEGORIES.map((c) => (
                  <li key={c} className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-2">
                      <span className={`h-2 w-2 rounded-full ${CATEGORY_COLORS[c]}`} />
                      {t(`fileStorage.categories.${c}`)}
                    </span>
                    <span className="tabular-nums text-muted-foreground">{formatBytes(storage.byCategory[c])}</span>
                  </li>
                ))}
              </ul>
              {storage.byCategory.deleted_project + storage.byCategory.orphan > 0 && (
                <p className="mt-3 text-xs text-muted-foreground">
                  {t('fileStorage.reclaimable', { size: formatBytes(storage.byCategory.deleted_project + storage.byCategory.orphan) })}
                </p>
              )}
            </>
          ) : (
            <p className="text-sm text-muted-foreground">
              {t('fileStorage.empty')}
            </p>
          )}
        </Panel>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <TopProjects
          title={t('top.costTitle')}
          description={t('top.costDescription')}
          rows={data.topByCost}
          metric={(p) => formatUsd(p.projectedRawUsd)}
          secondary={(p) => formatUsd(p.projectedPricedUsd)}
          metricLabel={t('top.ourCost')}
          secondaryLabel={t('top.priced')}
        />
        <TopProjects
          title={t('top.sizeTitle')}
          description={t('top.sizeDescription')}
          rows={data.topByFootprint}
          metric={(p) => formatBytes(p.dbSizeBytes + p.storageBytes)}
          secondary={(p) => formatBytes(p.dbSizeBytes)}
          metricLabel={t('top.total')}
          secondaryLabel={t('top.database')}
        />
      </div>

      <Panel className="mt-4" title={t('plans.title')} description={t('plans.description')} flush>
        <table className="w-full text-sm max-lg:min-w-[28rem]">
          <thead className="border-b bg-muted/40">
            <tr>
              <th className={th}>{t('plans.plan')}</th>
              <th className={thRight}>{t('plans.price')}</th>
              <th className={thRight}>{t('plans.teams')}</th>
              <th className={thRight}>{t('plans.paying')}</th>
              <th className={thRight}>{t('plans.revenue')}</th>
            </tr>
          </thead>
          <tbody>
            {data.plans.map((p) => (
              <tr
                key={p.name}
                onClick={() => setOpenPlan(p)}
                className="cursor-pointer border-b last:border-0 hover:bg-muted/40"
              >
                <td className={`${td} font-medium text-primary`}>{p.displayName}</td>
                <td className={tdRight}>{formatUsd(p.priceMonthlyUsd)}</td>
                <td className={tdRight}>{p.teams}</td>
                <td className={tdRight}>{p.paying}</td>
                <td className={tdRight}>{formatUsd(p.paying * p.priceMonthlyUsd)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Panel>

      <PlanTeamsDialog plan={openPlan} onClose={() => setOpenPlan(null)} />
    </>
  );
}

function PlanTeamsDialog({ plan, onClose }: { plan: ConsolePlanMix | null; onClose: () => void }) {
  const t = useTranslations('consoleHome.planDialog');
  const cost = plan?.teamList.reduce((s, team) => s + team.projectedRawUsd, 0) ?? 0;
  return (
    <Dialog open={!!plan} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[85vh] max-w-6xl overflow-hidden p-0">
        {plan && (
          <div className="flex max-h-[85vh] flex-col">
            <DialogHeader className="border-b px-6 py-4">
              <DialogTitle>{t('title', { plan: plan.displayName, count: plan.teams })}</DialogTitle>
              <DialogDescription>
                {t('description', { price: formatUsd(plan.priceMonthlyUsd), paying: plan.paying, cost: formatUsd(cost) })}
              </DialogDescription>
            </DialogHeader>
            <div className="min-h-0 overflow-auto">
              <table className="w-full whitespace-nowrap text-sm">
                <thead className="sticky top-0 border-b bg-muted">
                  <tr>
                    <th className={th}>{t('team')}</th>
                    <th className={th}>{t('owner')}</th>
                    <th className={th}>{t('status')}</th>
                    <th className={thRight}>{t('projects')}</th>
                    <th className={thRight}>{t('members')}</th>
                    <th className={thRight}>{t('footprint')}</th>
                    <th className={thRight}>{t('ourCost')}</th>
                    <th className={thRight}>{t('since')}</th>
                    <th className={thRight}>{t('renews')}</th>
                  </tr>
                </thead>
                <tbody>
                  {plan.teamList.map((team) => (
                    <tr key={team.id} className="border-b last:border-0 hover:bg-muted/40">
                      <td className={td}>
                        <Link
                          href={`/console/projects?q=${encodeURIComponent(team.name)}`}
                          className="font-medium hover:underline"
                          title={t('showProjects')}
                        >
                          {team.name}
                        </Link>
                        <div className="text-xs text-muted-foreground">{team.slug}</div>
                      </td>
                      <td className={`${td} text-muted-foreground`}>{team.ownerEmail ?? '—'}</td>
                      <td className={td}>
                        <StatusBadge status={team.status} />
                      </td>
                      <td className={tdRight}>{team.projects}</td>
                      <td className={tdRight}>{team.members}</td>
                      <td className={tdRight}>{team.footprintBytes ? formatBytes(team.footprintBytes) : '—'}</td>
                      <td className={`${tdRight} font-medium`}>{team.projectedRawUsd ? formatUsd(team.projectedRawUsd) : '—'}</td>
                      <td className={`${tdRight} text-muted-foreground`}>{formatDate(team.subscribedAt)}</td>
                      <td className={`${tdRight} text-muted-foreground`}>
                        {team.currentPeriodEnd && new Date(team.currentPeriodEnd).getTime() < Date.now() ? (
                          <span className="text-amber-600" title={t('lapsedHint')}>
                            {t('lapsed', { date: formatDate(team.currentPeriodEnd) })}
                          </span>
                        ) : (
                          formatDate(team.currentPeriodEnd)
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function TopProjects({
  title,
  description,
  rows,
  metric,
  secondary,
  metricLabel,
  secondaryLabel,
}: {
  title: string;
  description: string;
  rows: ConsoleTopProject[];
  metric: (p: ConsoleTopProject) => string;
  secondary: (p: ConsoleTopProject) => string;
  metricLabel: string;
  secondaryLabel: string;
}) {
  const t = useTranslations('consoleHome.top');
  return (
    <Panel title={title} description={description} flush>
      {rows.length === 0 ? (
        <p className="p-4 text-sm text-muted-foreground">{t('empty')}</p>
      ) : (
        <table className="w-full text-sm max-lg:min-w-[28rem]">
          <thead className="border-b bg-muted/40">
            <tr>
              <th className={th}>{t('project')}</th>
              <th className={thRight}>{secondaryLabel}</th>
              <th className={thRight}>{metricLabel}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((p) => (
              <tr key={p.id} className="border-b last:border-0 hover:bg-muted/40">
                <td className={td}>
                  <Link href={`/console/projects/${p.id}`} prefetch={false} className="font-medium hover:underline">
                    {p.name}
                  </Link>
                  <div className="text-xs text-muted-foreground">{p.teamName}</div>
                </td>
                <td className={`${tdRight} text-muted-foreground`}>{secondary(p)}</td>
                <td className={`${tdRight} font-medium`}>{metric(p)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Panel>
  );
}
