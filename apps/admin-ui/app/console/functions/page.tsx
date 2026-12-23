'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import { Ban, Gauge, Zap } from 'lucide-react';
import { api } from '@/lib/api';
import type { FunctionsConsoleOverview, FunctionsEgressEntry } from '@/lib/functions';
import { PageHeader, StatCard, Panel, Spinner, ErrorState, RefreshFailed, th, td, thRight, tdRight } from '@/components/console/ui';
import { formatDateTime } from '@/components/console/format';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { DataTable } from '@/components/ui/table';
import { Switch } from '@/components/ui/switch';
import { Label } from '@/components/ui/label';
import { confirmDialog, promptDialog } from '@/components/ui/confirm-dialog';
import { cn } from '@/lib/utils';

const SEVERITY_VARIANT = { high: 'danger', warning: 'warning', info: 'neutral' } as const;

/** Root console, Functions (Stage 19): top consumers, abuse signals, suspend, egress host log, default for new projects. */
export default function ConsoleFunctionsPage() {
  const [data, setData] = useState<FunctionsConsoleOverview | null>(null);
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
    } catch (err: any) {
      setError(err?.message || 'Could not load Functions');
    }
  }, []);

  const loadEgress = useCallback(async (days: number) => {
    const seq = ++egressRequest.current;
    setEgress(null);
    setEgressError(null);
    try {
      const next = await api.console.functions.egress(days);
      if (seq === egressRequest.current) setEgress(next);
    } catch (err: any) {
      if (seq === egressRequest.current) setEgressError(err?.message || 'Could not load the egress host log');
    }
  }, []);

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
      title: `Suspend Functions of ${name ?? projectId}?`,
      description: 'Every call, schedule and deploy of this project is refused from the next request on; its sandbox is stopped. The owner sees the reason and cannot turn it back on.',
      placeholder: 'Reason shown to the owner',
      confirmText: 'Suspend',
    });
    if (!reason?.trim()) return;
    setBusy(projectId);
    try {
      const r = await api.console.functions.suspend(projectId, reason.trim());
      toast.success(r.sandboxStopped ? 'Suspended; sandbox stopped' : 'Suspended; the sandbox will be stopped by the next sweep');
      await load();
    } catch (err: any) {
      toast.error(err?.message || 'Could not suspend');
    } finally {
      setBusy(null);
    }
  }

  async function unsuspend(projectId: string) {
    if (!(await confirmDialog({ title: 'Lift the suspension?', description: 'Functions answers again if the project switch is on.', confirmText: 'Lift' }))) return;
    setBusy(projectId);
    try {
      await api.console.functions.unsuspend(projectId);
      toast.success('Suspension lifted');
      await load();
    } catch (err: any) {
      toast.error(err?.message || 'Could not lift the suspension');
    } finally {
      setBusy(null);
    }
  }

  async function setDefaultOn(enabled: boolean) {
    const ok = await confirmDialog({
      title: enabled ? 'Start new projects with Functions on?' : 'Start new projects with Functions off?',
      description: enabled
        ? 'Only at the GA gate (roadmap Stage 21). Existing projects are not changed; they are backfilled in batches by scripts/ops/functions-enable-projects.mjs.'
        : 'Projects created from now on start with Functions off. Existing projects keep their switch.',
      confirmText: enabled ? 'Turn on' : 'Turn off',
    });
    if (!ok) return;
    setBusy('default');
    try {
      await api.console.functions.setDefaultOnForNewProjects(enabled);
      await load();
    } catch (err: any) {
      toast.error(err?.message || 'Could not change the default');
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
        title="Functions"
        description="Every plan includes Functions with its limits; at a limit calls stop (hard stop, nothing billed). Signals inform; nothing here acts on its own."
      />

      <RefreshFailed message={error} onRetry={() => void load()} />

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <StatCard label="Server and kill switch" value={data.server && data.killSwitchOpen ? 'Open' : 'Closed'} tone={data.server && data.killSwitchOpen ? 'good' : 'default'} icon={Zap} />
        <StatCard label="Projects with Functions on" value={data.enabledProjects.toLocaleString('en-US')} />
        <StatCard
          label="In flight (this replica)"
          value={data.inflight ? `${data.inflight.total} / ${data.inflight.maxInflight}` : '—'}
          hint={data.inflight ? `Free plans: ${data.inflight.free} / ${data.inflight.maxFreeInflight}` : undefined}
          icon={Gauge}
        />
        <StatCard label="Suspended" value={data.suspended.length} tone={data.suspended.length ? 'bad' : 'default'} icon={Ban} />
      </div>

      <Panel title="New projects" description={`Free accounts may have Functions on in ${data.freeProjectsPerAccount} projects across their Free teams (pool-fill rule).`}>
        <div className="flex items-center justify-between gap-4 p-4">
          <Label htmlFor="fn-default-on">Start new projects with Functions on</Label>
          <Switch id="fn-default-on" checked={data.defaultOnForNewProjects} disabled={busy === 'default'} onCheckedChange={(v) => void setDefaultOn(v)} aria-label="Start new projects with Functions on" />
        </div>
      </Panel>

      <Panel title="Abuse signals" description="Quota, refused and failing calls (24 h), deploy churn, egress refusals, switch-on bursts, Free accounts over the cap." flush>
        {data.signals.length === 0 ? (
          <p className="p-4 text-sm text-muted-foreground">No signals.</p>
        ) : (
          <DataTable caption="Abuse signals" className="rounded-none border-0">
            <thead>
              <tr>
                <th className={th}>Severity</th>
                <th className={th}>Signal</th>
                <th className={th}>Project or account</th>
                <th className={th}>Detail</th>
              </tr>
            </thead>
            <tbody>
              {data.signals.map((s, i) => (
                <tr key={`${s.kind}-${s.projectId ?? s.accountId ?? i}`} className="border-t">
                  <td className={td}>
                    <Badge variant={SEVERITY_VARIANT[s.severity] ?? 'neutral'}>{s.severity}</Badge>
                  </td>
                  <td className={td}>{s.kind.replace(/_/g, ' ')}</td>
                  <td className={cn(td, 'text-xs')}>
                    {s.projectId ? <Link href={`/console/projects/${s.projectId}`} className="underline-offset-2 hover:underline">{s.projectId}</Link> : s.accountId ?? 'platform'}
                  </td>
                  <td className={td}>{s.detail}</td>
                </tr>
              ))}
            </tbody>
          </DataTable>
        )}
      </Panel>

      <Panel title="Top consumers this month" description="Calls (refused ones included) against the plan's monthly calls per project." flush>
        {data.topConsumers.length === 0 ? (
          <p className="p-4 text-sm text-muted-foreground">No calls this month.</p>
        ) : (
          <DataTable caption="Top consumers this month" className="rounded-none border-0">
            <thead>
              <tr>
                <th className={th}>Project</th>
                <th className={th}>Plan</th>
                <th className={thRight}>Calls</th>
                <th className={thRight}>Of limit</th>
                <th className={thRight}>Compute</th>
                <th className={thRight}>Action</th>
              </tr>
            </thead>
            <tbody>
              {data.topConsumers.map((t) => (
                <tr key={t.projectId} className="border-t">
                  <td className={td}>
                    <Link href={`/console/projects/${t.projectId}`} className="font-medium underline-offset-2 hover:underline">
                      {t.name ?? t.projectId}
                    </Link>
                    <div className="text-xs text-muted-foreground">{t.teamName ?? ''}</div>
                  </td>
                  <td className={td}>{t.planName ?? '—'}{t.freeTier ? ' (free share)' : ''}</td>
                  <td className={tdRight}>{t.invocationsMonth.toLocaleString('en-US')}</td>
                  <td className={tdRight}>{t.percentOfLimit === null ? '—' : `${t.percentOfLimit} %`}</td>
                  <td className={tdRight}>{Math.round(t.computeMsMonth / 1000).toLocaleString('en-US')} s</td>
                  <td className={tdRight}>
                    {suspendedIds.has(t.projectId) ? (
                      <Button size="sm" variant="outline" disabled={busy === t.projectId} onClick={() => void unsuspend(t.projectId)}>Lift</Button>
                    ) : (
                      <Button size="sm" variant="destructive" disabled={busy === t.projectId} onClick={() => void suspend(t.projectId, t.name)}>Suspend</Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </DataTable>
        )}
      </Panel>

      <Panel title="Suspended projects" flush>
        {data.suspended.length === 0 ? (
          <p className="p-4 text-sm text-muted-foreground">None.</p>
        ) : (
          <DataTable caption="Suspended projects" className="rounded-none border-0">
            <thead>
              <tr>
                <th className={th}>Project</th>
                <th className={th}>Since</th>
                <th className={th}>Reason</th>
                <th className={thRight}>Action</th>
              </tr>
            </thead>
            <tbody>
              {data.suspended.map((s) => (
                <tr key={s.projectId} className="border-t">
                  <td className={td}>{s.name}</td>
                  <td className={td}>{formatDateTime(s.suspension?.at)}</td>
                  <td className={td}>{s.suspension?.reason}</td>
                  <td className={tdRight}>
                    <Button size="sm" variant="outline" disabled={busy === s.projectId} onClick={() => void unsuspend(s.projectId)}>Lift</Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </DataTable>
        )}
      </Panel>

      <Panel
        title="Egress host log"
        description="Outbound hosts per project from the egress proxy (host names and counts only)."
        actions={
          <div className="flex gap-1">
            {[1, 7].map((d) => (
              <Button key={d} size="sm" variant={egressDays === d ? 'default' : 'outline'} onClick={() => setEgressDays(d)}>
                {d === 1 ? 'Today' : '7 days'}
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
          <p className="p-4 text-sm text-muted-foreground">No reports. The proxy reports only when FN_EGRESS_REPORT_URL is set.</p>
        ) : (
          <DataTable caption="Egress host log" className="rounded-none border-0">
            <thead>
              <tr>
                <th className={th}>Project</th>
                <th className={th}>Host</th>
                <th className={thRight}>Port</th>
                <th className={th}>Decision</th>
                <th className={thRight}>Count</th>
              </tr>
            </thead>
            <tbody>
              {egress.slice(0, 300).map((e) => (
                <tr key={`${e.projectId}-${e.host}-${e.port}-${e.decision}`} className="border-t">
                  <td className={cn(td, 'text-xs')}>{e.projectId ?? 'no token'}</td>
                  <td className={cn(td, 'text-xs')}>{e.host}</td>
                  <td className={tdRight}>{e.port}</td>
                  <td className={td}><Badge variant={e.decision === 'deny' ? 'danger' : 'neutral'}>{e.decision}</Badge></td>
                  <td className={tdRight}>{e.count.toLocaleString('en-US')}</td>
                </tr>
              ))}
            </tbody>
          </DataTable>
        )}
      </Panel>
    </div>
  );
}
