'use client';

import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Gauge } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { api } from '@/lib/api';
import { formatDate, formatPercent } from '@/lib/format';
import { errorText } from '@/lib/i18n/error-text';
import { useServerTexts } from '@/lib/i18n/use-server-texts';
import { useTimeAgo } from '@/components/console/console-time';
import type { CapacityBenchmarkRun, CapacityHistoryPoint, CapacityOverview, SimulationInput } from '@/lib/capacity-types';
import { PageHeader, StatCard, Panel, Spinner, ErrorState, RefreshFailed, th, td } from '@/components/console/ui';
import { formatCount } from '@/components/console/format';
import { cn } from '@/lib/utils';
import { CapacityMeter, Sparkline, useFmtUnit, utilizationTone } from '@/components/console/capacity/meters';
import { SimulationPanel } from '@/components/console/capacity/simulation-panel';
import { TrendChart } from '@/components/console/capacity/trend-chart';

function headroomTone(pct: number | null): 'default' | 'good' | 'bad' {
  if (pct === null) return 'default';
  if (pct < 15) return 'bad';
  return 'good';
}

export default function CapacityPage() {
  const fmtUnit = useFmtUnit();
  const t = useTranslations('consoleCapacity');
  const tErrors = useTranslations('errors');
  const timeAgo = useTimeAgo();
  const [data, setData] = useState<CapacityOverview | null>(null);
  const serverTexts = useServerTexts(Boolean(data?.textCodes));
  const [history, setHistory] = useState<CapacityHistoryPoint[]>([]);
  const [benchmarks, setBenchmarks] = useState<CapacityBenchmarkRun[]>([]);
  const [scenarios, setScenarios] = useState<Record<string, SimulationInput>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [overview, hist, runs, saved] = await Promise.all([
        api.capacity.overview(),
        api.capacity.history(90).catch(() => []),
        api.capacity.benchmarks().catch(() => []),
        api.capacity.scenarios().catch(() => ({})),
      ]);
      setData(overview);
      setHistory(hist);
      setBenchmarks(runs);
      setScenarios(saved);
    } catch (err) {
      setError(errorText(err, tErrors, { fallback: t('loadFailed') }));
    } finally {
      setLoading(false);
    }
  }, [t, tErrors]);

  useEffect(() => {
    void load();
    const timer = setInterval(
      () =>
        void api.capacity
          .overview()
          .then((next) => {
            setData(next);
            setError(null);
          })
          .catch((err) => setError(errorText(err, tErrors, { fallback: t('loadFailed') }))),
      30_000,
    );
    return () => clearInterval(timer);
  }, [load, t, tErrors]);

  if (loading && !data) return <Spinner />;
  if (error && !data) return <ErrorState message={error} onRetry={load} />;
  if (!data) return <Spinner />;

  const m = data.model;
  const tenancy = data.metrics?.tenancy;
  const resources = (m?.perResource ?? []).map((r) => ({ ...r, label: serverTexts.line(r.label, data.textCodes) }));
  const bottleneck = resources.find((r) => r.key === m?.bottleneck);

  return (
    <div>
      <PageHeader
        title={t('title')}
        description={t('description')}
      />

      <RefreshFailed message={error} onRetry={() => void load()} />

      {(!data.enabled || data.seedValues || !data.fresh) && (
        <div className="mb-4 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
          <div className="flex items-center gap-2 font-medium">
            <AlertTriangle className="h-4 w-4 text-amber-600" /> {data.seedValues ? t('warning.seed') : t('warning.incomplete')}
          </div>
          <ul className="mt-1 list-disc pl-6 text-xs text-muted-foreground">
            {!data.enabled && <li>{t('warning.samplerOff')}</li>}
            {data.enabled && !data.fresh && <li>{t('warning.stale')}</li>}
            {data.seedValues && data.enabled && <li>{t('warning.filling')}</li>}
            {!data.benchmark.measured && <li>{t('warning.noBenchmark', { rps: data.benchmark.rpsPerReplica })}</li>}
          </ul>
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label={t('stats.projectsServed')}
          value={m ? formatCount(m.currentProjects) : '—'}
          hint={
            m
              ? [
                  t('stats.awake', { active: m.awakeProjects, asleep: m.asleepProjects }),
                  tenancy ? t('stats.documentProjects', { count: tenancy.projects.nosql }) : null,
                  t('stats.sampled', { when: timeAgo(data.sampledAt) }),
                ]
                  .filter(Boolean)
                  .join(' · ')
              : undefined
          }
          icon={Gauge}
        />
        <StatCard
          label={t('stats.organizations')}
          value={tenancy ? formatCount(tenancy.organizations) : '—'}
          hint={tenancy ? t('stats.organizationsHint', { paying: tenancy.payingOrganizations, when: timeAgo(data.sampledAt) }) : undefined}
        />
        <StatCard
          label={t('stats.maxProjects')}
          value={m?.maxProjects !== null && m ? formatCount(m.maxProjects) : '—'}
          hint={m?.maxProjectsAllAwake !== null && m ? t('stats.allAwake', { count: formatCount(m.maxProjectsAllAwake) }) : undefined}
        />
        <StatCard
          label={t('stats.headroom')}
          value={m?.headroomProjects !== null && m ? t('stats.headroomValue', { count: m.headroomProjects ?? 0, projects: formatCount(m.headroomProjects) }) : '—'}
          hint={
            m
              ? t('stats.headroomHint', {
                  estimate: !data.enabled || data.seedValues ? 'yes' : 'no',
                  percent: m.headroomPct ?? '—',
                  resource: bottleneck?.label ?? '—',
                })
              : undefined
          }
          // Seed values are a survey, not a measurement: never paint them as an alarm (#305).
          tone={!data.enabled || data.seedValues ? 'default' : headroomTone(m?.headroomPct ?? null)}
        />
      </div>

      <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span>{t('meta.data', { when: timeAgo(data.sampledAt) })}</span>
        <span>{t('meta.confidence', { percent: m ? Math.round(m.confidence * 100) : 0 })}</span>
        <span>
          {data.benchmark.latest
            ? t('meta.benchmark', {
                detail: `${data.benchmark.latest.scenario} ${data.benchmark.latest.finishedAt ? timeAgo(data.benchmark.latest.finishedAt) : ''}`,
              })
            : t('meta.benchmarkNone')}
        </span>
        {data.metrics?.host && <span>{t('meta.hostView', { source: data.metrics.host.source })}</span>}
      </div>

      <Panel className="mt-4" title={t('utilization.title')} description={t('utilization.description')} flush>
        <table className="w-full text-sm max-lg:min-w-[46rem]">
          <thead className="border-b bg-muted/40">
            <tr>
              <th className={th}>{t('utilization.resource')}</th>
              <th className={th}>{t('utilization.now')}</th>
              <th className={cn(th, 'w-[40%]')}>{t('utilization.utilization')}</th>
              <th className={th}>{t('utilization.perProject')}</th>
              <th className={th}>{t('utilization.day')}</th>
            </tr>
          </thead>
          <tbody>
            {resources.map((r) => {
              const tone = utilizationTone(r.utilization, r.target);
              return (
                <tr key={r.key} className="border-b last:border-0 hover:bg-muted/40">
                  <td className={td}>
                    <div className="font-medium">{r.label}</div>
                    <div className="text-xs text-muted-foreground">
                      {t('utilization.ceiling', { value: fmtUnit(r.ceiling, r.unit) })}
                      {!r.measured && <span className="ml-1 text-amber-600">{t('utilization.assumed')}</span>}
                    </div>
                  </td>
                  <td className={cn(td, 'tabular-nums')}>
                    {fmtUnit(r.current, r.unit)}
                    <div className={cn('text-xs', tone === 'critical' ? 'text-red-600' : tone === 'warning' ? 'text-amber-600' : 'text-muted-foreground')}>
                      {t('utilization.percentTarget', { percent: Math.round(r.utilization * 100), target: Math.round(r.target * 100) })}
                    </div>
                  </td>
                  <td className={td}>
                    <CapacityMeter utilization={r.utilization} target={r.target} label={`${r.label} ${formatPercent(r.utilization * 100, 0)}`} />
                  </td>
                  <td className={cn(td, 'tabular-nums text-muted-foreground')}>
                    {r.perProject > 0 ? `≈ ${fmtUnit(r.perProject, r.unit)}` : '—'}
                    {r.maxProjects !== null && <div className="text-xs">{t('utilization.fullAt', { count: formatCount(r.maxProjects) })}</div>}
                  </td>
                  <td className={td}>
                    <Sparkline points={data.sparklines[r.key] ?? []} max={r.ceiling} label={t('utilization.last24h', { resource: r.label })} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Panel>

      {data.metrics && (
        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <StatCard
            label={t('services.host')}
            value={data.metrics.host?.cpuPct !== null && data.metrics.host ? `${formatPercent(data.metrics.host.cpuPct)} CPU` : '—'}
            hint={
              data.metrics.host
                ? t('services.memory', { used: data.metrics.host.memUsedMb, total: data.metrics.host.memTotalMb, load: data.metrics.host.load1 })
                : t('services.notRead')
            }
          />
          <StatCard
            label="Postgres"
            value={data.metrics.postgres ? `${data.metrics.postgres.connections} / ${data.metrics.postgres.maxConnections}` : '—'}
            hint={
              data.metrics.postgres
                ? t('services.postgresHint', {
                    active: data.metrics.postgres.byState.active ?? 0,
                    idle: data.metrics.postgres.byState.idle ?? 0,
                    cache: data.metrics.postgres.cacheHitPct ?? '—',
                  })
                : t('services.notRead')
            }
          />
          <StatCard
            label={t('services.pooler')}
            value={data.metrics.pgbouncer ? t('services.pools', { count: data.metrics.pgbouncer.pools }) : '—'}
            hint={
              data.metrics.pgbouncer
                ? t('services.poolerHint', { clients: data.metrics.pgbouncer.clientConns, servers: data.metrics.pgbouncer.serverConns })
                : t('services.notRead')
            }
          />
          <StatCard
            label="Redis" // i18n-lint-disable-line -- product name
            value={data.metrics.redis ? `${data.metrics.redis.usedMb} MB` : '—'}
            hint={
              data.metrics.redis
                ? t('services.redisHint', { keyCount: data.metrics.redis.keys, keys: formatCount(data.metrics.redis.keys), evicted: data.metrics.redis.evictedKeys })
                : t('services.notRead')
            }
            tone={data.metrics.redis && data.metrics.redis.evictedKeys > 0 ? 'bad' : 'default'}
          />
        </div>
      )}

      <div className="mt-4">
        <SimulationPanel overview={data} scenarios={scenarios} onScenariosChange={() => api.capacity.scenarios().then(setScenarios).catch(() => {})} />
      </div>

      <div className="mt-4">
        <TrendChart history={history} />
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Panel title={t('recommendations.title')} description={t('recommendations.description')}>
          <ol className="list-decimal space-y-2 pl-5 text-sm">
            {data.recommendations.map((r, i) => (
              <li key={i}>{serverTexts.line(r, data.textCodes)}</li>
            ))}
          </ol>
        </Panel>
        <Panel title={t('benchmarks.title')} description={t('benchmarks.description')} flush>
          <table className="w-full whitespace-nowrap text-sm">
            <thead className="border-b bg-muted/40">
              <tr>
                <th className={th}>{t('benchmarks.when')}</th>
                <th className={th}>{t('benchmarks.scenario')}</th>
                <th className={th}>{t('benchmarks.target')}</th>
                <th className={th}>req/s</th>
                <th className={th}>p95</th>
                <th className={th}>{t('benchmarks.errors')}</th>
              </tr>
            </thead>
            <tbody>
              {benchmarks.length === 0 ? (
                <tr>
                  <td className={td} colSpan={6}>
                    <span className="text-muted-foreground">{t('benchmarks.empty')}</span>
                  </td>
                </tr>
              ) : (
                benchmarks.map((b) => (
                  <tr key={b.id} className="border-b last:border-0">
                    <td className={td}>{formatDate(b.startedAt)}</td>
                    <td className={td}>{b.scenario}</td>
                    <td className={td}>{b.target}</td>
                    <td className={cn(td, 'tabular-nums')}>{b.result?.rps ?? '—'}</td>
                    <td className={cn(td, 'tabular-nums')}>{b.result?.p95 !== undefined ? `${b.result.p95} ms` : '—'}</td>
                    <td className={cn(td, 'tabular-nums')}>{b.result?.errorRate !== undefined ? formatPercent(b.result.errorRate) : b.status.toLowerCase()}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </Panel>
      </div>
    </div>
  );
}
