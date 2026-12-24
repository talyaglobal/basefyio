'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { ArrowLeft, Globe, Lock, RefreshCw } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { errorText } from '@/lib/i18n/error-text';
import { api } from '@/lib/api';
import type { ConsoleProjectDetail } from '@/lib/console-types';
import { Button } from '@/components/ui/button';
import { formatBytes, formatCount, formatDate, formatNumber, formatUsd } from '@/components/console/format';
import { monthName, useTimeAgo } from '@/components/console/console-time';
import {
  ErrorState,
  RefreshFailed,
  Meter,
  PageHeader,
  Panel,
  Spinner,
  StatCard,
  StatusBadge,
  td,
  tdRight,
  th,
  thRight,
} from '@/components/console/ui';
import { cn } from '@/lib/utils';
import { setTabProjectName } from '@/lib/tab-title';
import { costLineText } from '@/lib/i18n/billing-text';
import { useActivityText } from '@/lib/i18n/use-activity-text';

// Values of the API that the page writes as words. A value that is not listed is shown as it is.
const ROLES = ['owner', 'admin', 'member'] as const;
const PLAN_STATUSES = ['active', 'past_due', 'canceled', 'trialing'] as const;
const DATABASE_TYPES = ['relational', 'nosql'] as const;
/** Supabase and ZIP are names, not words. */
const ORIGINS = ['manual', 'branch'] as const;

export default function ConsoleProjectPage() {
  const timeAgo = useTimeAgo();
  const t = useTranslations('consoleProjects.detail');
  const tCosts = useTranslations('costs');
  const activityText = useActivityText();
  const tErrors = useTranslations('errors');
  const { id } = useParams<{ id: string }>();
  const [data, setData] = useState<ConsoleProjectDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await api.console.project(id));
    } catch (err: any) {
      setError(errorText(err, tErrors, { fallback: t('loadFailed') }));
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    load();
  }, [load]);

  // The tab reads "<project> · Projects · basefyio console" (components/console/title-sync).
  const projectName = data?.project.name ?? null;
  useEffect(() => {
    setTabProjectName(projectName);
    return () => setTabProjectName(null);
  }, [projectName]);

  if (loading && !data) return <Spinner />;
  if (error && !data) return <ErrorState message={error} onRetry={load} />;
  if (!data) return <Spinner />;

  const { project, team, cost, storage, database } = data;
  const footprint = (database.sizeBytes ?? 0) + storage.totalBytes;
  const largestBucket = storage.buckets[0]?.sizeBytes ?? 0;
  const largestTable = database.tables[0]?.totalBytes ?? 0;
  const owner = team.members.find((m) => m.role === 'OWNER');
  const roleText = (value: string) => {
    const known = ROLES.find((role) => role === value);
    return known ? t(`role.${known}`) : value;
  };
  const planStatusText = (value: string) => {
    const known = PLAN_STATUSES.find((status) => status === value);
    return known ? t(`planStatus.${known}`) : value;
  };
  const databaseTypeText = (value: string) => {
    const known = DATABASE_TYPES.find((type) => type === value);
    return known ? t(`databaseType.${known}`) : value;
  };
  const originText = (value: string) => {
    const known = ORIGINS.find((origin) => origin === value);
    return known ? t(`origin.${known}`) : value;
  };
  const planText = team.plan ? `${team.plan.displayName} · ${planStatusText(team.plan.status.toLowerCase())}` : t('team.noPlan');

  return (
    <>
      <Link
        href="/console/projects"
        className="mb-4 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="h-4 w-4" /> {t('back')}
      </Link>

      <PageHeader
        title={
          <span className="flex items-center gap-2">
            {project.name}
            <StatusBadge status={project.status} />
          </span>
        }
        description={
          t('subtitle', {
            slug: project.slug,
            team: team.name,
            hasOwner: owner ? 'yes' : 'no',
            owner: owner?.email ?? '',
            date: formatDate(project.createdAt),
          })
        }
        actions={
          <Button variant="outline" size="sm" onClick={load} disabled={loading}>
            <RefreshCw className={cn('mr-2 h-3.5 w-3.5', loading && 'animate-spin')} />
            {t('remeasure')}
          </Button>
        }
      />

      <RefreshFailed message={error} onRetry={() => void load()} />

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label={t('footprint')}
          value={formatBytes(footprint)}
          hint={t('footprintHint', { database: formatBytes(database.sizeBytes), files: formatBytes(storage.totalBytes) })}
        />
        <StatCard
          label={t('fileStorage')}
          value={formatBytes(storage.totalBytes)}
          hint={t('fileStorageHint', { buckets: storage.buckets.length, objectCount: storage.objectCount, objects: formatCount(storage.objectCount) })}
        />
        <StatCard
          label={t('ourCost')}
          value={cost ? formatUsd(cost.projectedRawUsd) : '—'}
          hint={cost ? t('costSoFar', { amount: formatUsd(cost.rawUsd), tier: cost.computeTier }) : t('notBillable')}
        />
        <StatCard
          label={t('priced')}
          value={cost ? formatUsd(cost.projectedPricedUsd) : '—'}
          hint={
            team.plan
              ? t('teamPays', { amount: formatUsd(team.plan.priceMonthlyUsd), plan: team.plan.displayName })
              : t('noSubscription')
          }
        />
      </div>

      {cost && (
        <Panel className="mt-4" title={t('breakdown.title')} description={t('breakdown.description')} flush>
          <table className="w-full text-sm max-lg:min-w-[34rem]">
            <thead className="border-b bg-muted/40">
              <tr>
                <th className={th}>{t('breakdown.line')}</th>
                <th className={th}>{t('breakdown.usage')}</th>
                <th className={thRight}>{t('breakdown.soFar')}</th>
                <th className={thRight}>{t('breakdown.projected')}</th>
                <th className={thRight}>{t('breakdown.priced')}</th>
              </tr>
            </thead>
            <tbody>
              {cost.lines.map((l) => ({ ...l, ...costLineText(l, cost, tCosts) })).map((l) => (
                <tr key={l.key} className="border-b last:border-0">
                  <td className={`${td} font-medium`}>{l.label}</td>
                  <td className={`${td} text-muted-foreground`}>{l.detail}</td>
                  <td className={tdRight}>{formatUsd(l.rawUsd)}</td>
                  <td className={tdRight}>{formatUsd(l.projectedRawUsd)}</td>
                  <td className={`${tdRight} text-muted-foreground`}>{formatUsd(l.projectedPricedUsd)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot className="border-t bg-muted/40 font-medium">
              <tr>
                <td className={td} colSpan={2}>
                  {t('breakdown.total')}
                </td>
                <td className={tdRight}>{formatUsd(cost.rawUsd)}</td>
                <td className={tdRight}>{formatUsd(cost.projectedRawUsd)}</td>
                <td className={tdRight}>{formatUsd(cost.projectedPricedUsd)}</td>
              </tr>
            </tfoot>
          </table>
        </Panel>
      )}

      <div className="mt-4 grid gap-4 xl:grid-cols-2">
        <Panel
          title={t('buckets.title')}
          description={
            storage.live
              ? t('buckets.live')
              : storage.measuredAt
                ? t('buckets.fromPass', { ago: timeAgo(storage.measuredAt) })
                : t('buckets.notMeasured')
          }
          flush
        >
          {storage.buckets.length === 0 ? (
            <p className="p-4 text-sm text-muted-foreground">{t('buckets.none')}</p>
          ) : (
            <table className="w-full text-sm max-lg:min-w-[34rem]">
              <thead className="border-b bg-muted/40">
                <tr>
                  <th className={th}>{t('buckets.bucket')}</th>
                  <th className={thRight}>{t('buckets.objects')}</th>
                  <th className={thRight}>{t('buckets.size')}</th>
                  <th className={`${th} w-28`} />
                </tr>
              </thead>
              <tbody>
                {storage.buckets.map((b) => (
                  <tr key={b.bucket} className="border-b last:border-0">
                    <td className={td}>
                      <div className="flex items-center gap-1.5 font-medium">
                        {b.public === true ? (
                          <Globe className="h-3.5 w-3.5 text-amber-500" aria-label={t('buckets.public')} />
                        ) : b.public === false ? (
                          <Lock className="h-3.5 w-3.5 text-muted-foreground" aria-label={t('buckets.private')} />
                        ) : null}
                        {b.name}
                      </div>
                      <div className="text-xs text-muted-foreground">{b.bucket}</div>
                    </td>
                    <td className={tdRight}>{formatCount(b.objectCount)}</td>
                    <td className={`${tdRight} font-medium`}>{formatBytes(b.sizeBytes)}</td>
                    <td className={td}>
                      <Meter value={largestBucket ? b.sizeBytes / largestBucket : 0} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Panel>

        <Panel
          title={t('tables.title')}
          description={t('tables.description', { name: project.dbName, size: formatBytes(database.sizeBytes), ago: timeAgo(database.measuredAt) })}
          flush
        >
          {database.tablesError ? (
            <p className="p-4 text-sm text-muted-foreground">{t('tables.readFailed', { error: database.tablesError })}</p>
          ) : database.tables.length === 0 ? (
            <p className="p-4 text-sm text-muted-foreground">{t('tables.none')}</p>
          ) : (
            <table className="w-full text-sm max-lg:min-w-[34rem]">
              <thead className="border-b bg-muted/40">
                <tr>
                  <th className={th}>{t('tables.table')}</th>
                  <th className={thRight}>{t('tables.rows')}</th>
                  <th className={thRight}>{t('tables.indexes')}</th>
                  <th className={thRight}>{t('tables.total')}</th>
                  <th className={`${th} w-24`} />
                </tr>
              </thead>
              <tbody>
                {database.tables.map((table) => (
                  <tr key={`${table.schema}.${table.name}`} className="border-b last:border-0">
                    <td className={td}>
                      <span className="text-muted-foreground">{table.schema}.</span>
                      <span className="font-medium">{table.name}</span>
                    </td>
                    <td className={tdRight}>{formatCount(table.estimatedRows)}</td>
                    <td className={`${tdRight} text-muted-foreground`}>{formatBytes(table.indexBytes)}</td>
                    <td className={`${tdRight} font-medium`}>{formatBytes(table.totalBytes)}</td>
                    <td className={td}>
                      <Meter value={largestTable ? table.totalBytes / largestTable : 0} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Panel>
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-3">
        <Panel title={t('team.title')} description={t('team.description', { team: team.name, count: team.projectCount })} flush>
          <table className="w-full text-sm max-lg:min-w-[34rem]">
            <tbody>
              {team.members.map((m) => (
                <tr key={m.id} className="border-b last:border-0">
                  <td className={td}>
                    <div className="font-medium">{m.name ?? m.email}</div>
                    {m.name && <div className="text-xs text-muted-foreground">{m.email}</div>}
                  </td>
                  <td className={`${tdRight} text-xs text-muted-foreground`}>{roleText(m.role.toLowerCase())}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="border-t px-3 py-2 text-xs text-muted-foreground">
            {team.plan?.currentPeriodEnd
              ? t('team.planRenews', { plan: planText, date: formatDate(team.plan.currentPeriodEnd) })
              : t('team.plan', { plan: planText })}
          </div>
        </Panel>

        <Panel title={t('setup.title')}>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
            <dt className="text-muted-foreground">{t('setup.dataModel')}</dt>
            <dd>{databaseTypeText(project.databaseType.toLowerCase())}</dd>
            <dt className="text-muted-foreground">{t('setup.origin')}</dt>
            <dd>{originText(project.importSource.toLowerCase())}</dd>
            <dt className="text-muted-foreground">{t('setup.compute')}</dt>
            <dd>
              {data.infrastructure
                ? // i18n-lint-disable-next-line -- unit symbols and the status value of the API
                  `${formatNumber(data.infrastructure.pgMemoryMb)} MB · ${formatNumber(data.infrastructure.pgCpuMillis / 1000)} vCPU · ${data.infrastructure.status.toLowerCase()}`
                : cost ? t('setup.sharedTier', { tier: cost.computeTier }) : t('setup.shared')}
            </dd>
            <dt className="text-muted-foreground">{t('setup.apiRequests')}</dt>
            <dd>{cost ? t('setup.thisMonth', { value: formatCount(cost.apiRequests) }) : '—'}</dd>
            <dt className="text-muted-foreground">{t('setup.egress')}</dt>
            <dd>{cost ? t('setup.thisMonth', { value: formatBytes(cost.bandwidthBytes) }) : '—'}</dd>
            {project.deactivatedAt && (
              <>
                <dt className="text-muted-foreground">{t('setup.deactivated')}</dt>
                <dd>{formatDate(project.deactivatedAt)}</dd>
              </>
            )}
            {project.deletedAt && (
              <>
                <dt className="text-muted-foreground">{t('setup.deleted')}</dt>
                <dd>{formatDate(project.deletedAt)}</dd>
              </>
            )}
          </dl>
        </Panel>

        <Panel title={t('history.title')} description={t('history.description')} flush>
          {data.history.length === 0 ? (
            <p className="p-4 text-sm text-muted-foreground">{t('history.none')}</p>
          ) : (
            <table className="w-full text-sm max-lg:min-w-[34rem]">
              <thead className="border-b bg-muted/40">
                <tr>
                  <th className={th}>{t('history.month')}</th>
                  <th className={thRight}>{t('history.database')}</th>
                  <th className={thRight}>{t('history.files')}</th>
                  <th className={thRight}>{t('history.api')}</th>
                </tr>
              </thead>
              <tbody>
                {data.history.map((h) => (
                  <tr key={h.periodStart} className="border-b last:border-0">
                    <td className={td}>{monthName(h.periodStart)}</td>
                    <td className={tdRight}>{formatBytes(h.dbSizeBytes)}</td>
                    <td className={tdRight}>{formatBytes(h.storageBytes)}</td>
                    <td className={tdRight}>{formatCount(h.apiRequests)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Panel>

        <Panel title={t('activity.title')} description={t('activity.description')} flush>
          {!data.activity || data.activity.length === 0 ? (
            <p className="p-4 text-sm text-muted-foreground">{t('activity.none')}</p>
          ) : (
            <table className="w-full text-sm max-lg:min-w-[34rem]">
              <thead className="border-b bg-muted/40">
                <tr>
                  <th className={th}>{t('activity.when')}</th>
                  <th className={th}>{t('activity.who')}</th>
                  <th className={th}>{t('activity.what')}</th>
                </tr>
              </thead>
              <tbody>
                {data.activity.map((a) => ({ ...a, ...activityText(a) })).map((a) => (
                  <tr key={a.id} className="border-b last:border-0">
                    <td className={`${td} whitespace-nowrap`} title={a.createdAt}>{timeAgo(a.createdAt)}</td>
                    <td className={td} title={a.actorUserId ?? undefined}>{a.actorName ?? '—'}</td>
                    <td className={td}>
                      <span className="font-medium">{a.title}</span>
                      {a.detail && <span className="ml-1 text-muted-foreground">{a.detail}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Panel>
      </div>
    </>
  );
}
