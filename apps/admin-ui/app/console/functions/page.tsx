'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Ban, Gauge, Zap } from 'lucide-react';
import { api } from '@/lib/api';
import { errorText } from '@/lib/i18n/error-text';
import type { FunctionsConsoleOverview, FunctionsEgressEntry } from '@/lib/functions';
import { PageHeader, StatCard, Panel, Spinner, ErrorState, RefreshFailed, th, td, thRight, tdRight } from '@/components/console/ui';
import { formatDateTime } from '@/components/console/format';
import { formatNumber, formatPercent } from '@/lib/format';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { DataTable } from '@/components/ui/table';
import { Switch } from '@/components/ui/switch';
import { Label } from '@/components/ui/label';
import { confirmDialog, promptDialog } from '@/components/ui/confirm-dialog';
import { cn } from '@/lib/utils';
import { known } from '@/lib/i18n/known-text';
import { useServerTexts } from '@/lib/i18n/use-server-texts';

const SEVERITY_VARIANT = { high: 'danger', warning: 'warning', info: 'neutral' } as const;

/** Root console, Functions (Stage 19): top consumers, abuse signals, suspend, egress host log, default for new projects. */
export default function ConsoleFunctionsPage() {
  const t = useTranslations('consoleFunctions');
  const tErrors = useTranslations('errors');
  const [data, setData] = useState<FunctionsConsoleOverview | null>(null);
  const serverTexts = useServerTexts(Boolean(data?.signals.length));
  const [egress, setEgress] = useState<FunctionsEgressEntry[] | null>(null);
  const [egressDays, setEgressDays] = useState(1);
  const [egressError, setEgressError] = useState<string | null>(null);
  const egressRequest = useRef(0);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await api.console.functions.overview());
      setError(null);
    } catch (err) {
      setError(errorText(err, tErrors, { fallback: t('loadFailed') }));
    }
  }, [t, tErrors]);

  const loadEgress = useCallback(async (days: number) => {
    const seq = ++egressRequest.current;
    setEgress(null);
    setEgressError(null);
    try {
      const next = await api.console.functions.egress(days);
      if (seq === egressRequest.current) setEgress(next);
    } catch (err) {
      if (seq === egressRequest.current) setEgressError(errorText(err, tErrors, { fallback: t('egress.loadFailed') }));
    }
  }, [t, tErrors]);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 60_000);
    return () => clearInterval(t);
  }, [load]);

  useEffect(() => {
    void loadEgress(egressDays);
  }, [egressDays, loadEgress]);

  async function suspend(projectId: string, name: string | null) {
    const reason = await promptDialog({
      title: t('suspend.title', { name: name ?? projectId }),
      description: t('suspend.description'),
      placeholder: t('suspend.placeholder'),
      confirmText: t('suspend.action'),
    });
    if (!reason?.trim()) return;
    setBusy(projectId);
    try {
      const r = await api.console.functions.suspend(projectId, reason.trim());
      toast.success(r.sandboxStopped ? t('suspend.done') : t('suspend.doneLater'));
      await load();
    } catch (err) {
      toast.error(errorText(err, tErrors, { fallback: t('suspend.failed') }));
    } finally {
      setBusy(null);
    }
  }

  async function unsuspend(projectId: string) {
    if (!(await confirmDialog({ title: t('lift.title'), description: t('lift.description'), confirmText: t('lift.action') }))) return;
    setBusy(projectId);
    try {
      await api.console.functions.unsuspend(projectId);
      toast.success(t('lift.done'));
      await load();
    } catch (err) {
      toast.error(errorText(err, tErrors, { fallback: t('lift.failed') }));
    } finally {
      setBusy(null);
    }
  }

  async function setDefaultOn(enabled: boolean) {
    const ok = await confirmDialog({
      title: enabled ? t('newProjects.onTitle') : t('newProjects.offTitle'),
      description: enabled ? t('newProjects.onDescription') : t('newProjects.offDescription'),
      confirmText: enabled ? t('newProjects.turnOn') : t('newProjects.turnOff'),
    });
    if (!ok) return;
    setBusy('default');
    try {
      await api.console.functions.setDefaultOnForNewProjects(enabled);
      await load();
    } catch (err) {
      toast.error(errorText(err, tErrors, { fallback: t('newProjects.failed') }));
    } finally {
      setBusy(null);
    }
  }

  if (error && !data) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!data) return <Spinner />;

  const suspendedIds = new Set(data.suspended.map((s) => s.projectId));

  return (
    <div className="space-y-6">
      <PageHeader
        title={t('title')}
        description={t('description')}
      />

      <RefreshFailed message={error} onRetry={() => void load()} />

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <StatCard label={t('stats.server')} value={data.server && data.killSwitchOpen ? t('stats.open') : t('stats.closed')} tone={data.server && data.killSwitchOpen ? 'good' : 'default'} icon={Zap} />
        <StatCard label={t('stats.enabledProjects')} value={formatNumber(data.enabledProjects)} />
        <StatCard
          label={t('stats.inflight')}
          value={data.inflight ? `${data.inflight.total} / ${data.inflight.maxInflight}` : '—'}
          hint={data.inflight ? t('stats.inflightFree', { free: data.inflight.free, max: data.inflight.maxFreeInflight }) : undefined}
          icon={Gauge}
        />
        <StatCard label={t('stats.suspended')} value={data.suspended.length} tone={data.suspended.length ? 'bad' : 'default'} icon={Ban} />
      </div>

      <Panel title={t('newProjects.title')} description={t('newProjects.summary', { count: data.freeProjectsPerAccount })}>
        <div className="flex items-center justify-between gap-4 p-4">
          <Label htmlFor="fn-default-on">{t('newProjects.label')}</Label>
          <Switch id="fn-default-on" checked={data.defaultOnForNewProjects} disabled={busy === 'default'} onCheckedChange={(v) => void setDefaultOn(v)} aria-label={t('newProjects.label')} />
        </div>
      </Panel>

      <Panel title={t('signals.title')} description={t('signals.description')} flush>
        {data.signals.length === 0 ? (
          <p className="p-4 text-sm text-muted-foreground">{t('signals.empty')}</p>
        ) : (
          <DataTable caption={t('signals.title')} className="rounded-none border-0 max-lg:[&>table]:min-w-[40rem]">
            <thead>
              <tr>
                <th className={th}>{t('signals.severity')}</th>
                <th className={th}>{t('signals.signal')}</th>
                <th className={th}>{t('signals.subject')}</th>
                <th className={th}>{t('signals.detail')}</th>
              </tr>
            </thead>
            <tbody>
              {data.signals.map((s, i) => (
                <tr key={`${s.kind}-${s.projectId ?? s.accountId ?? i}`} className="border-t">
                  <td className={td}>
                    <Badge variant={SEVERITY_VARIANT[s.severity] ?? 'neutral'}>{t.has(`severity.${s.severity}`) ? t(`severity.${s.severity}`) : s.severity}</Badge>
                  </td>
                  <td className={td}>{known(t, 'signals.kind', s.kind, s.kind.replace(/_/g, ' '))}</td>
                  <td className={cn(td, 'text-xs')}>
                    {s.projectId ? <Link href={`/console/projects/${s.projectId}`} className="underline-offset-2 hover:underline">{s.projectId}</Link> : s.accountId ?? t('signals.platform')}
                  </td>
                  <td className={td}>{serverTexts.text(s.detail, s.detailCode)}</td>
                </tr>
              ))}
            </tbody>
          </DataTable>
        )}
      </Panel>

      <Panel title={t('consumers.title')} description={t('consumers.description')} flush>
        {data.topConsumers.length === 0 ? (
          <p className="p-4 text-sm text-muted-foreground">{t('consumers.empty')}</p>
        ) : (
          <DataTable caption={t('consumers.title')} className="rounded-none border-0 max-lg:[&>table]:min-w-[40rem]">
            <thead>
              <tr>
                <th className={th}>{t('columns.project')}</th>
                <th className={th}>{t('consumers.plan')}</th>
                <th className={thRight}>{t('consumers.calls')}</th>
                <th className={thRight}>{t('consumers.ofLimit')}</th>
                <th className={thRight}>{t('consumers.compute')}</th>
                <th className={thRight}>{t('columns.action')}</th>
              </tr>
            </thead>
            <tbody>
              {data.topConsumers.map((row) => (
                <tr key={row.projectId} className="border-t">
                  <td className={td}>
                    <Link href={`/console/projects/${row.projectId}`} className="font-medium underline-offset-2 hover:underline">
                      {row.name ?? row.projectId}
                    </Link>
                    <div className="text-xs text-muted-foreground">{row.teamName ?? ''}</div>
                  </td>
                  <td className={td}>{row.planName ?? '—'}{row.freeTier ? ` ${t('consumers.freeShare')}` : ''}</td>
                  <td className={tdRight}>{formatNumber(row.invocationsMonth)}</td>
                  <td className={tdRight}>{formatPercent(row.percentOfLimit)}</td>
                  <td className={tdRight}>{formatNumber(Math.round(row.computeMsMonth / 1000))} s</td>
                  <td className={tdRight}>
                    {suspendedIds.has(row.projectId) ? (
                      <Button size="sm" variant="outline" disabled={busy === row.projectId} onClick={() => void unsuspend(row.projectId)}>{t('lift.action')}</Button>
                    ) : (
                      <Button size="sm" variant="destructive" disabled={busy === row.projectId} onClick={() => void suspend(row.projectId, row.name)}>{t('suspend.action')}</Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </DataTable>
        )}
      </Panel>

      <Panel title={t('suspended.title')} flush>
        {data.suspended.length === 0 ? (
          <p className="p-4 text-sm text-muted-foreground">{t('suspended.empty')}</p>
        ) : (
          <DataTable caption={t('suspended.title')} className="rounded-none border-0 max-lg:[&>table]:min-w-[40rem]">
            <thead>
              <tr>
                <th className={th}>{t('columns.project')}</th>
                <th className={th}>{t('suspended.since')}</th>
                <th className={th}>{t('suspended.reason')}</th>
                <th className={thRight}>{t('columns.action')}</th>
              </tr>
            </thead>
            <tbody>
              {data.suspended.map((s) => (
                <tr key={s.projectId} className="border-t">
                  <td className={td}>{s.name}</td>
                  <td className={td}>{formatDateTime(s.suspension?.at)}</td>
                  <td className={td}>{s.suspension?.reason}</td>
                  <td className={tdRight}>
                    <Button size="sm" variant="outline" disabled={busy === s.projectId} onClick={() => void unsuspend(s.projectId)}>{t('lift.action')}</Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </DataTable>
        )}
      </Panel>

      <Panel
        title={t('egress.title')}
        description={t('egress.description')}
        actions={
          <div className="flex gap-1">
            {[1, 7].map((d) => (
              <Button key={d} size="sm" variant={egressDays === d ? 'default' : 'outline'} onClick={() => setEgressDays(d)}>
                {d === 1 ? t('egress.today') : t('egress.sevenDays')}
              </Button>
            ))}
          </div>
        }
        flush
      >
        {egressError ? (
          <div className="p-4">
            <ErrorState message={egressError} onRetry={() => void loadEgress(egressDays)} />
          </div>
        ) : !egress ? (
          <Spinner />
        ) : egress.length === 0 ? (
          <p className="p-4 text-sm text-muted-foreground">{t('egress.empty')}</p>
        ) : (
          <DataTable caption={t('egress.title')} className="rounded-none border-0 max-lg:[&>table]:min-w-[40rem]">
            <thead>
              <tr>
                <th className={th}>{t('columns.project')}</th>
                <th className={th}>{t('egress.host')}</th>
                <th className={thRight}>{t('egress.port')}</th>
                <th className={th}>{t('egress.decision')}</th>
                <th className={thRight}>{t('egress.count')}</th>
              </tr>
            </thead>
            <tbody>
              {egress.slice(0, 300).map((e) => (
                <tr key={`${e.projectId}-${e.host}-${e.port}-${e.decision}`} className="border-t">
                  <td className={cn(td, 'text-xs')}>{e.projectId ?? t('egress.noToken')}</td>
                  <td className={cn(td, 'text-xs')}>{e.host}</td>
                  <td className={tdRight}>{e.port}</td>
                  <td className={td}><Badge variant={e.decision === 'deny' ? 'danger' : 'neutral'}>{t.has(`decision.${e.decision}`) ? t(`decision.${e.decision}`) : e.decision}</Badge></td>
                  <td className={tdRight}>{formatNumber(e.count)}</td>
                </tr>
              ))}
            </tbody>
          </DataTable>
        )}
      </Panel>
    </div>
  );
}
