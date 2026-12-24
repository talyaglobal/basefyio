'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Activity, AlertTriangle, Plus, Wrench } from 'lucide-react';
import { formatFixed } from '@/lib/billing-format';
import { api } from '@/lib/api';
import type { ComponentState, ConsoleStatus, IncidentStatus, IncidentView, ProbeDetailRow, ProbeName } from '@/lib/platform-status-types';
import { PageHeader, StatCard, Panel, Spinner, ErrorState, RefreshFailed, th, td } from '@/components/console/ui';
import { formatDateTime, formatNumber, formatPercent, utcIso } from '@/components/console/format';
import { formatDateInputValue } from '@/lib/format';
import { errorText } from '@/lib/i18n/error-text';
import { useServerTexts } from '@/lib/i18n/use-server-texts';
import { useTimeAgo } from '@/components/console/console-time';
import { AlertProjectLinks } from '@/components/console/alert-project-links';
import { Button } from '@/components/ui/button';
import { confirmDialog, promptDialog } from '@/components/ui/confirm-dialog';
import { cn } from '@/lib/utils';

const STATE_TONE: Record<ComponentState, string> = {
  operational: 'bg-emerald-500',
  degraded: 'bg-amber-500',
  down: 'bg-red-500',
  unknown: 'bg-muted-foreground/40',
};

const NEXT_STATUS: Record<IncidentStatus, IncidentStatus | null> = {
  INVESTIGATING: 'IDENTIFIED',
  IDENTIFIED: 'MONITORING',
  MONITORING: 'RESOLVED',
  RESOLVED: null,
};

function pct(v: number | null): string {
  return formatPercent(v, v !== null && v >= 99.99 ? 3 : 2);
}

function dayColour(availabilityPct: number | null): string {
  if (availabilityPct === null) return 'bg-muted-foreground/20';
  if (availabilityPct >= 99.97) return 'bg-emerald-500';
  if (availabilityPct >= 99) return 'bg-amber-500';
  return 'bg-red-500';
}

function burnTone(rate: number): string {
  if (rate >= 14.4) return 'text-red-600';
  if (rate >= 6) return 'text-amber-600';
  return 'text-muted-foreground';
}

/** A code the API sends, as a word of the interface; a code without one is shown as it is, in lower case. */
function useCodeLabel() {
  const t = useTranslations('consoleReliability');
  return useCallback(
    (group: 'state' | 'status' | 'impact', code: string) => {
      const key = `${group}.${code}` as 'state.operational';
      return t.has(key) ? t(key) : code.toLowerCase();
    },
    [t],
  );
}

export default function ReliabilityPage() {
  const timeAgo = useTimeAgo();
  const t = useTranslations('consoleReliability');
  const tErrors = useTranslations('errors');
  const label = useCodeLabel();
  const [data, setData] = useState<ConsoleStatus | null>(null);
  const serverTexts = useServerTexts(Boolean(data));
  const shown = (english: string) => serverTexts.line(english, data?.textCodes);
  const probeDetail = (p: ProbeDetailRow) => (p.detail ? serverTexts.text(p.detail, p.detailCode) : '');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await api.platformStatus.console());
      setError(null);
    } catch (err) {
      setError(errorText(err, tErrors, { fallback: t('loadFailed') }));
    } finally {
      setLoading(false);
    }
  }, [t, tErrors]);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 60_000);
    return () => clearInterval(t);
  }, [load]);

  async function newIncident(maintenance: boolean) {
    const title = await promptDialog({
      title: maintenance ? t('newIncident.maintenanceTitle') : t('newIncident.incidentTitle'),
      description: maintenance ? t('newIncident.maintenanceDescription') : t('newIncident.incidentDescription'),
      confirmText: maintenance ? t('newIncident.announce') : t('newIncident.open'),
    } as any);
    if (!title) return;
    setBusy('new');
    try {
      await api.platformStatus.createIncident({
        title,
        impact: maintenance ? 'NONE' : 'MINOR',
        excludedFromSlo: maintenance,
        status: maintenance ? 'MONITORING' : 'INVESTIGATING',
      });
      toast.success(maintenance ? t('newIncident.announced') : t('newIncident.opened'));
      await load();
    } catch (err) {
      toast.error(errorText(err, tErrors, { fallback: t('newIncident.saveFailed') }));
    } finally {
      setBusy(null);
    }
  }

  async function advance(i: IncidentView) {
    const next = NEXT_STATUS[i.status];
    if (!next) return;
    const text = await promptDialog({
      title: next === 'RESOLVED' ? t('advance.resolveTitle') : t(`advance.markTitle.${next}`),
      description: t('advance.note'),
      confirmText: next === 'RESOLVED' ? t('advance.resolve') : t('advance.update'),
    } as any);
    if (text === null) return;
    setBusy(i.id);
    try {
      await api.platformStatus.updateIncident(i.id, { status: next, text: text || undefined });
      toast.success(next === 'RESOLVED' ? t('advance.resolved') : t('advance.updated'));
      await load();
    } catch (err) {
      toast.error(errorText(err, tErrors, { fallback: t('updateFailed') }));
    } finally {
      setBusy(null);
    }
  }

  async function toggleMaintenance(i: IncidentView) {
    const ok = await confirmDialog({
      title: i.excludedFromSlo ? t('maintenance.countTitle') : t('maintenance.markTitle'),
      description: i.excludedFromSlo ? t('maintenance.countDescription') : t('maintenance.markDescription'),
      confirmText: i.excludedFromSlo ? t('maintenance.countConfirm') : t('maintenance.markConfirm'),
    });
    if (!ok) return;
    setBusy(i.id);
    try {
      await api.platformStatus.updateIncident(i.id, { excludedFromSlo: !i.excludedFromSlo });
      await load();
    } catch (err) {
      toast.error(errorText(err, tErrors, { fallback: t('updateFailed') }));
    } finally {
      setBusy(null);
    }
  }

  if (loading && !data) return <Spinner />;
  if (error && !data) return <ErrorState message={error} onRetry={load} />;
  if (!data) return <Spinner />;

  const apiComponent = data.components.find((c) => c.probe === 'api');
  const worst = data.components.reduce(
    (acc, c) => Math.min(acc, c.month.availabilityPct ?? 100),
    100,
  );
  const openIncidents = data.incidents.open.filter((i) => !i.excludedFromSlo);

  return (
    <div>
      <PageHeader
        title={t('title')}
        description={t('description')}
        actions={
          <div className="flex gap-2">
            <Button size="sm" variant="outline" onClick={() => newIncident(true)} disabled={busy === 'new'}>
              <Wrench className="mr-1.5 h-3.5 w-3.5" /> {t('announceMaintenance')}
            </Button>
            <Button size="sm" onClick={() => newIncident(false)} disabled={busy === 'new'}>
              <Plus className="mr-1.5 h-3.5 w-3.5" /> {t('openIncident')}
            </Button>
          </div>
        }
      />

      <RefreshFailed message={error} onRetry={() => void load()} />

      {(!data.enabled || !data.tokenConfigured || !data.canary.configured) && (
        <div className="mb-4 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
          <div className="flex items-center gap-2 font-medium">
            <AlertTriangle className="h-4 w-4 text-amber-600" /> {t('incomplete.title')}
          </div>
          <ul className="mt-1 list-disc pl-6 text-xs text-muted-foreground">
            {!data.enabled && <li>{t('incomplete.proberOff')}</li>}
            {!data.tokenConfigured && <li>{t('incomplete.noMonitorToken')}</li>}
            {!data.canary.configured && (
              <li>
                {t('canary.missing')}{' '}
                <button
                  type="button"
                  className="underline underline-offset-2 disabled:opacity-50"
                  disabled={busy === 'canary'}
                  onClick={async () => {
                    const ok = await confirmDialog({
                      title: t('canary.confirmTitle'),
                      description: t('canary.confirmDescription'),
                      confirmText: t('canary.confirm'),
                    });
                    if (!ok) return;
                    setBusy('canary');
                    try {
                      await api.platformStatus.createCanary();
                      toast.success(t('canary.created'));
                      await load();
                    } catch (err) {
                      toast.error(errorText(err, tErrors, { fallback: t('canary.failed') }));
                    } finally {
                      setBusy(null);
                    }
                  }}
                >
                  {busy === 'canary' ? t('canary.creating') : t('canary.createNow')}
                </button>
              </li>
            )}
          </ul>
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label={t('stats.overall')}
          value={data.live ? label('state', data.overall) : t('stats.stale')}
          hint={data.live ? t('stats.updated', { ago: timeAgo(data.generatedAt) }) : t('stats.noProbe')}
          icon={Activity}
          tone={data.overall === 'operational' ? 'good' : data.overall === 'down' ? 'bad' : 'default'}
        />
        <StatCard
          label={t('stats.worst')}
          value={pct(worst === 100 ? (apiComponent?.month.availabilityPct ?? null) : worst)}
          hint={t('stats.worstHint')}
          tone={worst < 99.9 ? 'bad' : 'default'}
        />
        <StatCard
          label={t('stats.latency')}
          value={data.apiLatencyP95Ms === null ? '—' : `${data.apiLatencyP95Ms} ms`}
          hint={t('stats.latencyHint')}
          tone={data.apiLatencyP95Ms !== null && data.apiLatencyP95Ms > 300 ? 'bad' : 'default'}
        />
        <StatCard
          label={t('stats.errorRate')}
          value={formatPercent(data.errorRatePct)}
          hint={t('stats.errorRateHint')}
          tone={data.errorRatePct !== null && data.errorRatePct > 0.1 ? 'bad' : 'default'}
        />
      </div>
      <p className="mt-2 text-xs text-muted-foreground">
        {t.rich('subscribers', {
          confirmed: data.subscribers?.confirmed ?? 0,
          pending: data.subscribers?.pending ?? 0,
          hasPending: data.subscribers?.pending ? 'yes' : 'no',
          b: (chunks) => <strong className="text-foreground">{chunks}</strong>,
        })}
      </p>

      <Panel className="mt-4" title={t('indicators.title')} description={t('indicators.description')} flush>
        <div className="overflow-x-auto">
          <table className="w-full whitespace-nowrap text-sm">
            <thead className="border-b bg-muted/40">
              <tr>
                <th className={th}>{t('indicators.indicator')}</th>
                <th className={th}>{t('indicators.now')}</th>
                <th className={th}>{t('indicators.month')}</th>
                <th className={th}>{t('indicators.budgetLeft')}</th>
                <th className={th}>{t('indicators.burn')}</th>
                <th className={th}>{t('indicators.days90')}</th>
                <th className={th}>{t('indicators.last90Days')}</th>
              </tr>
            </thead>
            <tbody>
              {data.components.map((c) => {
                const b = data.burn[c.probe as ProbeName];
                return (
                  <tr key={c.probe} className="border-b last:border-0 hover:bg-muted/40">
                    <td className={td}>
                      <div className="font-medium">{shown(c.label)}</div>
                      <div className="text-xs text-muted-foreground">{t('indicators.target', { pct: formatNumber(c.targetPct) })}</div>
                    </td>
                    <td className={td}>
                      <span className="inline-flex items-center gap-1.5">
                        <span className={cn('h-2 w-2 rounded-full', STATE_TONE[c.state])} />
                        {label('state', c.state)}
                        {c.latencyMs !== null && <span className="text-xs text-muted-foreground">{c.latencyMs} ms</span>}
                      </span>
                    </td>
                    <td className={cn(td, c.month.availabilityPct !== null && c.month.availabilityPct < c.targetPct && 'text-red-600 font-medium')}>
                      {pct(c.month.availabilityPct)}
                      <div className="text-xs text-muted-foreground">{t('indicators.downObserved', { down: formatNumber(c.month.downMinutes), observed: formatNumber(c.month.observedMinutes) })}</div>
                    </td>
                    <td className={cn(td, c.month.remainingMinutes <= 0 && 'text-red-600 font-medium')}>
                      {t('indicators.budget', { remaining: formatFixed(c.month.remainingMinutes, 1), budget: formatFixed(c.month.budgetMinutes, 1) })}
                    </td>
                    <td className={td}>
                      {b ? (
                        <span>
                          <span className={burnTone(b.h1)}>{formatNumber(b.h1)}</span> / <span className={burnTone(b.h6)}>{formatNumber(b.h6)}</span> /{' '}
                          <span className={burnTone(b.h24)}>{formatNumber(b.h24)}</span>
                        </span>
                      ) : '—'}
                    </td>
                    <td className={td}>
                      <div className="flex h-4 w-44 gap-[1px]">
                        {c.days.map((d) => (
                          <span key={d.day} className={cn('flex-1 rounded-[1px]', dayColour(d.availabilityPct))} title={`${formatDateInputValue(d.day)}: ${d.availabilityPct === null ? t('indicators.noData') : pct(d.availabilityPct)}`} />
                        ))}
                      </div>
                    </td>
                    <td className={td}>{pct(c.last90d.availabilityPct)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Panel>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Panel title={t('incidents.title')} description={t('incidents.summary', { open: openIncidents.length, maintenance: data.maintenance.length })}>
          {data.incidents.open.length === 0 && data.maintenance.length === 0 && data.incidents.recent.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('incidents.empty')}</p>
          ) : (
            <ul className="space-y-3">
              {[...data.incidents.open, ...data.maintenance, ...data.incidents.recent].map((i) => (
                <li key={i.id} className="rounded-lg border p-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className="font-medium">
                        {shown(i.title)}
                        {i.auto && <span className="ml-2 rounded bg-muted px-1.5 py-0.5 text-[10px] uppercase text-muted-foreground">{t('incidents.auto')}</span>}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {i.excludedFromSlo ? t('incidents.maintenance') : `${label('status', i.status)} · ${label('impact', i.impact)}`} · <span title={`${utcIso(i.startedAt)} (UTC)`}>{formatDateTime(i.startedAt)}</span> →{' '}
                        {i.resolvedAt ? <span title={`${utcIso(i.resolvedAt)} (UTC)`}>{formatDateTime(i.resolvedAt)}</span> : t('incidents.ongoing')}
                        {i.components.length > 0 && <> · {i.components.map((id) => shown(data.componentOptions.find((c) => c.id === id)?.label ?? id)).join(', ')}</>}
                      </div>
                    </div>
                    <div className="flex gap-1.5">
                      {NEXT_STATUS[i.status] && (
                        <Button size="sm" variant="outline" disabled={busy === i.id} onClick={() => advance(i)}>
                          {NEXT_STATUS[i.status] === 'RESOLVED' ? t('advance.resolve') : `→ ${label('status', NEXT_STATUS[i.status]!)}`}
                        </Button>
                      )}
                      {i.status !== 'RESOLVED' && (
                        <Button size="sm" variant="ghost" disabled={busy === i.id} onClick={() => toggleMaintenance(i)} title={t('incidents.toggleMaintenance')}>
                          <Wrench className="h-3.5 w-3.5" />
                        </Button>
                      )}
                    </div>
                  </div>
                  {i.updates.length > 0 && (
                    <ol className="mt-2 space-y-1 border-l pl-3 text-xs">
                      {i.updates.slice().reverse().slice(0, 4).map((u) => (
                        <li key={u.ts}>
                          <span className="text-muted-foreground" title={`${utcIso(u.ts)} (UTC)`}>{formatDateTime(u.ts)} · {label('status', u.status)}</span> {shown(u.text)}
                        </li>
                      ))}
                    </ol>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel title={t('timeline.title')} description={t('timeline.description')}>
          {data.deploys.length === 0 && data.events.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('timeline.empty')}</p>
          ) : (
            <ul className="space-y-1.5 text-sm">
              {[
                ...data.deploys.map((d) => ({ key: `d-${d.id}`, at: d.startedAt, text: d.note ? t('timeline.deployNote', { tag: d.imageTag, note: d.note }) : t('timeline.deploy', { tag: d.imageTag }), tone: 'text-muted-foreground', metadata: null as unknown })),
                ...data.events.map((e) => ({ key: `e-${e.id}`, at: e.occurredAt, text: `${e.source}: ${shown(e.title)}`, tone: e.severity === 'critical' ? 'text-red-600' : 'text-amber-600', metadata: e.metadata })),
              ]
                .sort((a, b) => (a.at < b.at ? 1 : -1))
                .slice(0, 40)
                .map((row) => (
                  <li key={row.key} className="flex gap-3">
                    <span className="w-44 shrink-0 text-xs text-muted-foreground" title={`${utcIso(row.at)} (UTC)`}>{formatDateTime(row.at)}</span>
                    <div className="min-w-0">
                      <span className={row.tone}>{row.text}</span>
                      <AlertProjectLinks metadata={row.metadata} />
                    </div>
                  </li>
                ))}
            </ul>
          )}
        </Panel>
      </div>

      <Panel className="mt-4" title={t('probes.title')} description={t('probes.description', { vantages: data.vantages.join(', ') || t('probes.noVantage') })} flush>
        <div className="overflow-x-auto">
          <table className="w-full whitespace-nowrap text-sm">
            <thead className="border-b bg-muted/40">
              <tr>
                <th className={th}>{t('probes.when')}</th>
                <th className={th}>{t('indicators.indicator')}</th>
                <th className={th}>{t('probes.vantage')}</th>
                <th className={th}>{t('probes.result')}</th>
                <th className={th}>{t('probes.latency')}</th>
                <th className={th}>{t('probes.detail')}</th>
              </tr>
            </thead>
            <tbody>
              {data.probes.length === 0 ? (
                <tr>
                  <td className={td} colSpan={6}>
                    <span className="text-muted-foreground">{t('probes.empty')}</span>
                  </td>
                </tr>
              ) : (
                data.probes.map((p) => (
                  <tr key={`${p.probe}-${p.vantage}-${p.ts}`} className="border-b last:border-0 hover:bg-muted/40">
                    <td className={td} title={`${utcIso(p.ts)} (UTC)`}>{formatDateTime(p.ts)}</td>
                    <td className={td}>{p.probe}</td>
                    <td className={td}>{p.vantage}</td>
                    <td className={cn(td, p.ok ? 'text-emerald-600' : 'text-red-600')}>{p.ok ? t('probes.ok') : p.statusCode ? t('probes.failCode', { code: String(p.statusCode) }) : t('probes.fail')}</td>
                    <td className={td}>{p.latencyMs === null ? '—' : `${p.latencyMs} ms`}</td>
                    <td className={cn(td, 'max-w-[320px] truncate text-muted-foreground')} title={probeDetail(p)}>{probeDetail(p)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Panel>
    </div>
  );
}
