'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useFormatter, useTranslations } from 'next-intl';
import { projectStatusText } from '@/lib/project-status';
import { ChevronDown, ChevronRight, Loader2, RefreshCw, Server } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import type { InfraCostConfig, PlatformCostReport, PlatformTeamCost, ProjectCostReport } from '@/lib/types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { formatUsd } from '@/lib/format-usd';
import { formatBytes, formatNumber } from '@/lib/format';
import { FormSelect } from '@/components/ui/form-select';
import { errorText } from '@/lib/i18n/error-text';

function fmtSigned(n: number): string {
  const abs = formatUsd(Math.abs(n));
  return n < 0 ? `-${abs}` : abs;
}

function marginClass(n: number): string {
  return n < 0 ? 'text-danger-text' : 'text-success-text';
}

function PlanBadge({ plan }: { plan: PlatformTeamCost['plan'] }) {
  const text = useTranslations('consoleCosts.badge');
  if (!plan) return <span className="text-xs text-muted-foreground">{text('noPlan')}</span>;
  const legacy = plan.name === 'legacy';
  return (
    <span
      className={`rounded-xs px-2 py-0.5 text-xs font-medium ${
        legacy
          ? 'bg-info-subtle text-info-text'
          : plan.priceMonthlyUsd > 0
            ? 'bg-success-subtle text-success-text'
            : 'bg-muted text-muted-foreground'
      }`}
      title={plan.status}
    >
      {plan.displayName}
      {plan.priceMonthlyUsd > 0 ? ` · ${text('perMonth', { price: formatUsd(plan.priceMonthlyUsd) })}` : ''}
    </span>
  );
}

function ProjectRows({ projects }: { projects: ProjectCostReport[] }) {
  const statusText = useTranslations('common.projectState');
  return (
    <>
      {projects.map((p) => (
        <tr key={p.projectId} className="border-b border-dashed text-xs text-muted-foreground">
          <td className="py-1.5 pl-9 pr-3">
            <span className="text-foreground/90">{p.name}</span>
            <span className="ml-2 rounded-xs bg-muted px-1.5 py-0.5 text-xs">{p.computeTier}</span>
            {p.status !== 'ACTIVE' && <span className="ml-1 text-xs">{projectStatusText(p.status, statusText)}</span>}
          </td>
          <td className="py-1.5 pr-3 text-right tabular-nums">{formatNumber(Math.round(p.activeHours))} h</td>
          <td className="py-1.5 pr-3 text-right tabular-nums">{formatBytes(p.dbSizeBytes)}</td>
          <td className="py-1.5 pr-3 text-right tabular-nums">{formatBytes(p.storageBytes)}</td>
          <td className="py-1.5 pr-3 text-right tabular-nums">{formatBytes(p.bandwidthBytes)}</td>
          <td className="py-1.5 pr-3 text-right tabular-nums">{formatNumber(p.apiRequests)}</td>
          <td className="py-1.5 pr-3 text-right tabular-nums">{formatUsd(p.rawUsd)}</td>
          <td className="py-1.5 pr-3 text-right tabular-nums">{formatUsd(p.projectedRawUsd)}</td>
          <td className="py-1.5 pr-3 text-right tabular-nums text-foreground/90">{formatUsd(p.projectedPricedUsd)}</td>
          <td />
        </tr>
      ))}
    </>
  );
}

function TeamRow({ team, expanded, onToggle }: { team: PlatformTeamCost; expanded: boolean; onToggle: () => void }) {
  const text = useTranslations('consoleCosts.team');
  const Chevron = expanded ? ChevronDown : ChevronRight;
  const sum = (pick: (p: ProjectCostReport) => number) => team.projects.reduce((s, p) => s + pick(p), 0);
  return (
    <>
      <tr className="cursor-pointer border-b hover:bg-muted/40 transition-colors" onClick={onToggle}>
        <td className="py-2.5 pr-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); onToggle(); }}
              aria-expanded={expanded}
              aria-label={expanded ? text('hideProjects', { team: team.teamName }) : text('showProjects', { team: team.teamName })}
              className="rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Chevron className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            </button>
            <div className="min-w-0">
              <div className="font-medium text-foreground truncate">{team.teamName}</div>
              <div className="text-xs text-muted-foreground truncate">
                {team.teamSlug} · {text('projects', { count: team.projects.length })}
              </div>
            </div>
            <PlanBadge plan={team.plan} />
          </div>
        </td>
        <td className="py-2.5 pr-3 text-right tabular-nums text-muted-foreground">{formatNumber(Math.round(sum((p) => p.activeHours)))} h</td>
        <td className="py-2.5 pr-3 text-right tabular-nums text-muted-foreground">{formatBytes(sum((p) => p.dbSizeBytes))}</td>
        <td className="py-2.5 pr-3 text-right tabular-nums text-muted-foreground">{formatBytes(sum((p) => p.storageBytes))}</td>
        <td className="py-2.5 pr-3 text-right tabular-nums text-muted-foreground">{formatBytes(sum((p) => p.bandwidthBytes))}</td>
        <td className="py-2.5 pr-3 text-right tabular-nums text-muted-foreground">{formatNumber(sum((p) => p.apiRequests))}</td>
        <td className="py-2.5 pr-3 text-right tabular-nums">{formatUsd(team.totals.rawUsd)}</td>
        <td className="py-2.5 pr-3 text-right tabular-nums font-medium">{formatUsd(team.totals.projectedRawUsd)}</td>
        <td className="py-2.5 pr-3 text-right tabular-nums">{formatUsd(team.totals.projectedPricedUsd)}</td>
        <td className={`py-2.5 text-right tabular-nums font-medium ${marginClass(team.marginUsd)}`}>{fmtSigned(team.marginUsd)}</td>
      </tr>
      {expanded && <ProjectRows projects={team.projects} />}
    </>
  );
}

type Draft = InfraCostConfig;

function NumberField({
  label,
  value,
  onChange,
  step = 'any',
  hint,
}: {
  label: string;
  value: number;
  onChange: (n: number) => void;
  step?: string;
  hint?: string;
}) {
  return (
    <label className="block min-w-0 text-xs">
      <span className="block truncate text-muted-foreground" title={label}>{label}</span>
      <Input
        type="number"
        step={step}
        min={0}
        value={Number.isFinite(value) ? value : ''}
        onChange={(e) => onChange(e.target.value === '' ? NaN : Number(e.target.value))}
        className="mt-1 h-8 text-sm"
      />
      {hint && <span className="mt-0.5 block text-xs text-muted-foreground">{hint}</span>}
    </label>
  );
}

function RatesEditor({
  config,
  onSaved,
  onCancel,
}: {
  config: InfraCostConfig;
  onSaved: (next: InfraCostConfig) => void;
  onCancel: () => void;
}) {
  const text = useTranslations('consoleCosts.rates');
  const tErrors = useTranslations('errors');
  const [draft, setDraft] = useState<Draft>(() => JSON.parse(JSON.stringify(config)));
  const [saving, setSaving] = useState(false);

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((d) => ({ ...d, [key]: value }));
  const setServer = <K extends keyof Draft['server']>(key: K, value: Draft['server'][K]) =>
    setDraft((d) => ({ ...d, server: { ...d.server, [key]: value } }));

  const save = async () => {
    setSaving(true);
    try {
      const next = await api.billing.updateManagementCostConfig(draft);
      toast.success(text('saved'));
      onSaved(next);
    } catch (e: any) {
      toast.error(errorText(e, tErrors, { fallback: text('saveFailed') }));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="rounded-lg border bg-background/50 p-4 space-y-5">
      <div>
        <h3 className="text-sm font-medium">{text('host')}</h3>
        <p className="text-xs text-muted-foreground">{text('hostHint')}</p>
        <div className="mt-3 grid grid-cols-2 gap-3 md:grid-cols-5">
          <label className="block text-xs col-span-2 md:col-span-1">
            <span className="text-muted-foreground">{text('label')}</span>
            <Input value={draft.server.label} onChange={(e) => setServer('label', e.target.value)} className="mt-1 h-8 text-sm" />
          </label>
          <NumberField label={text('monthlyCost')} value={draft.server.monthlyCostUsd} onChange={(n) => setServer('monthlyCostUsd', n)} />
          <NumberField label="vCPU" value={draft.server.vcpu} onChange={(n) => setServer('vcpu', n)} />
          <NumberField label={text('memory')} value={draft.server.memoryGb} onChange={(n) => setServer('memoryGb', n)} />
          <NumberField label={text('volume')} value={draft.server.volumeGb} onChange={(n) => setServer('volumeGb', n)} hint={text('volumeHint')} />
        </div>
      </div>

      <div>
        <h3 className="text-sm font-medium">{text('unitRates')}</h3>
        <div className="mt-3 grid grid-cols-2 gap-3 md:grid-cols-4">
          <NumberField label={text('disk')} value={draft.diskUsdPerGbMonth} onChange={(n) => set('diskUsdPerGbMonth', n)} />
          <NumberField label={text('egress')} value={draft.egressUsdPerGb} onChange={(n) => set('egressUsdPerGb', n)} />
          <NumberField label={text('apiRequests')} value={draft.apiRequestsUsdPerMillion} onChange={(n) => set('apiRequestsUsdPerMillion', n)} hint={text('apiRequestsHint')} />
          <NumberField label={text('markup')} value={draft.markup} onChange={(n) => set('markup', n)} step="0.1" hint={text('markupHint')} />
        </div>
      </div>

      <div>
        <div className="flex items-center justify-between gap-3">
          <h3 className="text-sm font-medium">{text('computeTiers')}</h3>
          <Button
            type="button"
            variant="outline"
            size="sm"
            // i18n-lint-disable-next-line -- the new tier's name, saved with the rates as data
            onClick={() => set('computeTiers', [...draft.computeTiers, { name: 'New', vcpu: 1, memoryGb: 2 }])}
          >
            {text('addTier')}
          </Button>
        </div>
        <div className="mt-2 space-y-2">
          {draft.computeTiers.map((t, i) => (
            <div key={i} className="grid grid-cols-[repeat(3,minmax(0,1fr))_auto] gap-2 items-end">
              <label className="block min-w-0 text-xs">
                <span className="text-muted-foreground">{text('name')}</span>
                <Input
                  value={t.name}
                  onChange={(e) => set('computeTiers', draft.computeTiers.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))}
                  className="mt-1 h-8 text-sm"
                />
              </label>
              <NumberField label="vCPU" value={t.vcpu} onChange={(n) => set('computeTiers', draft.computeTiers.map((x, j) => (j === i ? { ...x, vcpu: n } : x)))} />
              <NumberField label={text('memory')} value={t.memoryGb} onChange={(n) => set('computeTiers', draft.computeTiers.map((x, j) => (j === i ? { ...x, memoryGb: n } : x)))} />
              <Button type="button" variant="ghost" size="sm" onClick={() => set('computeTiers', draft.computeTiers.filter((_, j) => j !== i))}>
                {text('remove')}
              </Button>
            </div>
          ))}
        </div>
      </div>

      <div>
        <div className="flex items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-medium">{text('sharedSizing')}</h3>
            <p className="text-xs text-muted-foreground">{text('sharedSizingHint')}</p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => set('sharedTierByDbSize', [...draft.sharedTierByDbSize, { maxDbGb: 100, tier: draft.computeTiers[0]?.name ?? 'Micro' }])}
          >
            {text('addRule')}
          </Button>
        </div>
        <div className="mt-2 space-y-2">
          {draft.sharedTierByDbSize.map((r, i) => (
            <div key={i} className="grid grid-cols-[repeat(2,minmax(0,1fr))_auto] gap-2 items-end">
              <label className="block min-w-0 text-xs">
                <span className="block truncate text-muted-foreground" title={text('databaseUnder')}>{text('databaseUnder')}</span>
                <Input
                  type="number"
                  step="any"
                  min={0}
                  value={r.maxDbGb ?? ''}
                  onChange={(e) =>
                    set('sharedTierByDbSize', draft.sharedTierByDbSize.map((x, j) => (j === i ? { ...x, maxDbGb: e.target.value === '' ? null : Number(e.target.value) } : x)))
                  }
                  className="mt-1 h-8 text-sm"
                />
              </label>
              <label className="block min-w-0 text-xs">
                <span className="text-muted-foreground">{text('tier')}</span>
                <FormSelect
                  value={r.tier}
                  onChange={(e) => set('sharedTierByDbSize', draft.sharedTierByDbSize.map((x, j) => (j === i ? { ...x, tier: e.target.value } : x)))}
                  className="mt-1 h-8 w-full"
>
                  {draft.computeTiers.map((t) => (
                    <option key={t.name} value={t.name}>
                      {t.name}
                    </option>
                  ))}
                </FormSelect>
              </label>
              <Button type="button" variant="ghost" size="sm" onClick={() => set('sharedTierByDbSize', draft.sharedTierByDbSize.filter((_, j) => j !== i))}>
                {text('remove')}
              </Button>
            </div>
          ))}
        </div>
      </div>

      <div>
        <div className="flex items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-medium">{text('otherCosts')}</h3>
            <p className="text-xs text-muted-foreground">
              {text('otherCostsHint')}
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            // i18n-lint-disable-next-line -- the new item's label, saved with the rates as data
            onClick={() => set('extraMonthlyCosts', [...(draft.extraMonthlyCosts ?? []), { label: 'New item', monthlyCostUsd: 0 }])}
          >
            {text('addItem')}
          </Button>
        </div>
        <div className="mt-2 space-y-2">
          {(draft.extraMonthlyCosts ?? []).map((x, i) => (
            <div key={i} className="grid grid-cols-[repeat(2,minmax(0,1fr))_auto] gap-2 items-end">
              <label className="block min-w-0 text-xs">
                <span className="text-muted-foreground">{text('item')}</span>
                <Input
                  value={x.label}
                  maxLength={80}
                  onChange={(e) => set('extraMonthlyCosts', (draft.extraMonthlyCosts ?? []).map((y, j) => (j === i ? { ...y, label: e.target.value } : y)))}
                  className="mt-1 h-8 text-sm"
                />
              </label>
              <NumberField
                label={text('monthlyCost')}
                value={x.monthlyCostUsd}
                onChange={(n) => set('extraMonthlyCosts', (draft.extraMonthlyCosts ?? []).map((y, j) => (j === i ? { ...y, monthlyCostUsd: n } : y)))}
              />
              <Button type="button" variant="ghost" size="sm" onClick={() => set('extraMonthlyCosts', (draft.extraMonthlyCosts ?? []).filter((_, j) => j !== i))}>
                {text('remove')}
              </Button>
            </div>
          ))}
        </div>
      </div>

      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" size="sm" onClick={onCancel} disabled={saving}>
          {text('cancel')}
        </Button>
        <Button type="button" size="sm" onClick={save} disabled={saving}>
          {saving ? text('saving') : text('save')}
        </Button>
      </div>
    </div>
  );
}

/** Negative margin reads red, positive green, zero stays neutral. */
export function marginTone(value: number): 'good' | 'bad' | undefined {
  if (value < 0) return 'bad';
  if (value > 0) return 'good';
  return undefined;
}

/**
 * Root/management view: every team's projects with what they cost us, what
 * the customer would see at the markup, and the margin against the plan price.
 */
export function InfraCostsTab({ hideHeading = false }: { hideHeading?: boolean } = {}) {
  const text = useTranslations('consoleCosts');
  const tErrors = useTranslations('errors');
  // For load(), which must not run again when the translator changes.
  const errorsRef = useRef(tErrors);
  errorsRef.current = tErrors;
  const format = useFormatter();
  const [report, setReport] = useState<PlatformCostReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [editing, setEditing] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [planFilter, setPlanFilter] = useState<string>('all');
  const [query, setQuery] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setReport(await api.billing.managementProjectCosts());
    } catch (e: any) {
      setError(errorText(e, errorsRef.current, { fallback: '' }));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const refreshMeasurements = async () => {
    setRefreshing(true);
    try {
      const r = await api.billing.refreshManagementProjectCosts();
      toast.success(text('tab.remeasured', { count: r.projects }));
      await load();
    } catch (e: any) {
      toast.error(errorText(e, tErrors, { fallback: text('tab.refreshFailed') }));
    } finally {
      setRefreshing(false);
    }
  };

  const planNames = useMemo(() => {
    const names = new Set<string>();
    report?.teams.forEach((t) => names.add(t.plan?.name ?? 'none'));
    return Array.from(names).sort();
  }, [report]);

  const visibleTeams = useMemo(() => {
    if (!report) return [];
    const q = query.trim().toLowerCase();
    return report.teams.filter((t) => {
      if (planFilter !== 'all' && (t.plan?.name ?? 'none') !== planFilter) return false;
      if (!q) return true;
      return (
        t.teamName.toLowerCase().includes(q) ||
        t.teamSlug.toLowerCase().includes(q) ||
        t.projects.some((p) => p.name.toLowerCase().includes(q) || p.slug.toLowerCase().includes(q))
      );
    });
  }, [report, planFilter, query]);

  const toggle = (id: string) => {
    const next = new Set(expanded);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setExpanded(next);
  };

  const internal = report?.summary.internal;
  const internalText =
    internal && (internal.teams > 0 || internal.projects > 0)
      ? (internal.payingSubscriptions ?? 0) > 0
        ? text('summary.internalWithSubscriptions', { teams: internal.teams, projects: internal.projects, subscriptions: internal.payingSubscriptions! })
        : text('summary.internal', { teams: internal.teams, projects: internal.projects })
      : null;
  const extraCosts = report?.config.extraMonthlyCosts?.length ?? 0;

  const summaryCards: { id: string; label: string; value: string; hint: string; tone?: 'good' | 'bad' }[] = report
    ? [
        {
          id: 'actualBill',
          label: text('summary.actualBill'),
          value: formatUsd(report.summary.actualMonthlyBillUsd),
          hint: extraCosts > 0 ? text('summary.actualBillHint', { server: report.config.server.label, count: extraCosts }) : report.config.server.label,
        },
        {
          id: 'share',
          label: text('summary.share'),
          value: formatUsd(report.summary.allocatedRawUsd),
          hint:
            report.summary.billShare < 1
              ? text('summary.shareScaledHint', { estimate: formatUsd(report.summary.tierEstimateRawUsd), percent: Math.round(report.summary.billShare * 100) })
              : text('summary.shareHint', { percent: Math.round(report.summary.recoveryRatio * 100) }),
        },
        { id: 'priced', label: text('summary.priced', { markup: String(report.config.markup) }), value: formatUsd(report.summary.allocatedPricedUsd), hint: text('summary.pricedHint') },
        {
          id: 'mrr',
          label: text('summary.mrr'),
          value: formatUsd(report.summary.planRevenueUsd),
          hint: !report.summary.pastDueTeams
            ? text('summary.mrrHint', { paying: report.summary.payingTeams })
            : report.summary.pastDueRevenueUsd
              ? text('summary.mrrPastDueRevenueHint', { paying: report.summary.payingTeams, pastDue: report.summary.pastDueTeams, amount: formatUsd(report.summary.pastDueRevenueUsd) })
              : text('summary.mrrPastDueHint', { paying: report.summary.payingTeams, pastDue: report.summary.pastDueTeams }),
        },
        {
          id: 'costed',
          label: text('summary.costed'),
          value: `${report.summary.teams} / ${report.summary.projects}`,
          hint: `${text('summary.costedHint')}${internalText ? ` ${internalText}` : ''}`,
        },
        { id: 'marginAllocated', label: text('summary.marginAllocated'), value: fmtSigned(report.summary.marginVsAllocatedUsd), tone: marginTone(report.summary.marginVsAllocatedUsd), hint: text('summary.marginAllocatedHint') },
        { id: 'marginBill', label: text('summary.marginBill'), value: fmtSigned(report.summary.marginVsBillUsd), tone: marginTone(report.summary.marginVsBillUsd), hint: text('summary.marginBillHint') },
      ]
    : [];

  const periodDate = (iso: string) => format.dateTime(new Date(iso), { month: 'short', day: 'numeric', timeZone: 'UTC' });

  return (
    <div className="space-y-6">
      <div className={`flex flex-wrap items-start gap-4 ${hideHeading ? 'justify-end' : 'justify-between'}`}>
        {!hideHeading && (
          <div className="flex items-center gap-2">
            <Server className="h-5 w-5 text-muted-foreground" />
            <div>
              <h2 className="text-base font-semibold">{text('tab.title')}</h2>
              <p className="text-sm text-muted-foreground">
                {text('tab.description')}
              </p>
            </div>
          </div>
        )}
        <div className="flex items-center gap-2">
          <Button type="button" variant="outline" size="sm" onClick={refreshMeasurements} disabled={refreshing || loading}>
            {refreshing ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="mr-1.5 h-3.5 w-3.5" />}
            {text('tab.remeasure')}
          </Button>
          <Button type="button" size="sm" variant={editing ? 'secondary' : 'default'} onClick={() => setEditing((v) => !v)} disabled={!report}>
            {editing ? text('tab.closeRates') : text('tab.editRates')}
          </Button>
        </div>
      </div>

      {editing && report && (
        <RatesEditor
          config={report.config}
          onCancel={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            load();
          }}
        />
      )}

      {loading && !report ? (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> {text('tab.loading')}
        </div>
      ) : error !== null ? (
        <div className="rounded-lg border border-danger-border bg-danger-subtle p-4 text-sm text-danger-text">{error || text('tab.loadFailed')}</div>
      ) : report ? (
        <>
          <div className="flex flex-wrap gap-2">
            {summaryCards.map((c) => (
              <div
                key={c.id}
                className={`rounded-md border bg-background px-3 py-2 max-sm:w-full ${c.tone === 'bad' ? 'border-red-500/50' : c.tone === 'good' ? 'border-emerald-500/50' : ''}`}
              >
                <div className="text-xs font-medium text-muted-foreground">{c.label}</div>
                <div
                  className={`text-lg font-semibold tabular-nums ${c.tone === 'bad' ? 'text-red-600 dark:text-red-400' : c.tone === 'good' ? 'text-emerald-600 dark:text-emerald-400' : ''}`}
                >
                  {c.value}
                </div>
                {c.hint && <div className="text-xs text-muted-foreground">{c.hint}</div>}
              </div>
            ))}
          </div>

          <div className="text-xs text-muted-foreground">
            {text('tab.period', {
              start: periodDate(report.period.start),
              end: periodDate(report.period.end),
              percent: Math.round(report.period.elapsedFraction * 100),
              days: report.period.daysLeft,
            })}
            {' '}{text('tab.computeNote')}
            {report.storagePending ? ` ${text('tab.storagePending')}` : ''}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Input
              placeholder={text('tab.search')}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="h-8 w-64 text-sm"
            />
            <FormSelect
              value={planFilter}
              aria-label={text('tab.filterByPlan')}
              onChange={(e) => setPlanFilter(e.target.value)}
              className="h-8"
>
              <option value="all">{text('tab.allPlans')}</option>
              {planNames.map((n) => (
                <option key={n} value={n}>
                  {n === 'none' ? text('tab.noPlan') : n.charAt(0).toUpperCase() + n.slice(1)}
                </option>
              ))}
            </FormSelect>
            <span className="text-xs text-muted-foreground">
              {text('tab.teamCount', { visible: visibleTeams.length, total: report.teams.length })}
            </span>
            <button
              type="button"
              className="ml-auto text-xs text-link hover:underline"
              onClick={() => setExpanded(expanded.size ? new Set() : new Set(visibleTeams.map((t) => t.teamId)))}
            >
              {expanded.size ? text('tab.collapseAll') : text('tab.expandAll')}
            </button>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full min-w-[1100px] text-sm">
              <thead>
                <tr className="border-b text-left text-xs text-muted-foreground [&_th]:whitespace-nowrap">
                  <th className="pb-2 pr-3 font-medium">{text('columns.name')}</th>
                  <th className="pb-2 pr-3 font-medium text-right">{text('columns.compute')}</th>
                  <th className="pb-2 pr-3 font-medium text-right">{text('columns.database')}</th>
                  <th className="pb-2 pr-3 font-medium text-right">{text('columns.files')}</th>
                  <th className="pb-2 pr-3 font-medium text-right">{text('columns.egress')}</th>
                  <th className="pb-2 pr-3 font-medium text-right">{text('columns.apiRequests')}</th>
                  <th className="pb-2 pr-3 font-medium text-right">{text('columns.costSoFar')}</th>
                  <th className="pb-2 pr-3 font-medium text-right">{text('columns.costMonth')}</th>
                  <th className="pb-2 pr-3 font-medium text-right">{text('columns.pricedMonth')}</th>
                  <th className="pb-2 pr-2 font-medium text-right">{text('columns.margin')}</th>
                </tr>
              </thead>
              <tbody>
                {visibleTeams.length === 0 && (
                  <tr>
                    <td colSpan={10} className="py-6 text-center text-sm text-muted-foreground">
                      {query.trim() ? text('tab.noMatchQuery', { query: query.trim() }) : text('tab.noMatchFilter')}
                    </td>
                  </tr>
                )}
                {visibleTeams.map((t) => (
                  <TeamRow key={t.teamId} team={t} expanded={expanded.has(t.teamId)} onToggle={() => toggle(t.teamId)} />
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : null}
    </div>
  );
}
