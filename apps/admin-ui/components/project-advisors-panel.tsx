'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { CheckCircle2, Copy, Gauge, Lightbulb, Loader2, RefreshCw, Shield } from 'lucide-react';
import { api } from '@/lib/api';
import {
  ADVISOR_RULE_LIMIT,
  canApplyFix,
  groupFindingsByRule,
  type AdvisorCategory,
  type AdvisorFinding,
  type AdvisorFindingGroup,
  type AdvisorReport,
  type AdvisorSeverity,
} from '@/lib/advisors';
import { useProject } from '@/contexts/project-context';
import { Button } from '@/components/ui/button';
import { PageHeader } from '@/components/ui/page-header';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { formatDateTime } from '@/lib/format';
import { cn } from '@/lib/utils';
import { localizeFinding, skippedChecks } from '@/lib/i18n/advisor-text';
import { errorText } from '@/lib/i18n/error-text';

const CATEGORIES: { key: AdvisorCategory; icon: typeof Shield }[] = [
  { key: 'security', icon: Shield },
  { key: 'performance', icon: Gauge },
];

const SEVERITY_STYLE: Record<AdvisorSeverity, string> = {
  error: 'border-danger/40 bg-danger/10 text-danger-text',
  warn: 'border-warning/40 bg-warning/10 text-warning-text',
  info: 'border-info/40 bg-info/10 text-info-text',
};

function SeverityBadge({ severity }: { severity: AdvisorSeverity }) {
  const t = useTranslations('advisors.severity');
  return (
    <span className={cn('inline-flex shrink-0 items-center rounded-xs border px-2 py-0.5 text-xs font-medium', SEVERITY_STYLE[severity])}>
      {t(severity)}
    </span>
  );
}

const STORAGE_RULES = ['owner-only', 'authenticated-read', 'owner-write'] as const;

function FindingCard({ finding, onApply }: { finding: AdvisorFinding; onApply?: (f: AdvisorFinding, choice?: string) => Promise<void> }) {
  const t = useTranslations('advisors.finding');
  const tRules = useTranslations('advisors.storageRule');
  const tCopy = useTranslations('common.copy');
  const [applying, setApplying] = useState(false);
  // A rule a newer API offers has no words here yet: it is shown as the API writes it.
  const ruleLabel = (choice: string) => {
    const rule = STORAGE_RULES.find((r) => r === choice);
    return rule ? tRules(rule) : choice;
  };
  const applicable = !!onApply && canApplyFix(finding);

  async function apply() {
    if (!onApply) return;
    const ok = await confirmDialog({
      title: t('applyTitle'),
      description: t('applyDescription', { sql: finding.fixSql }),
    });
    if (!ok) return;
    setApplying(true);
    try {
      await onApply(finding);
    } finally {
      setApplying(false);
    }
  }

  async function applyChoice(choice: string) {
    if (!onApply || finding.action?.kind !== 'storage_policy') return;
    const ok = await confirmDialog({
      title: t('setRuleTitle', { rule: ruleLabel(choice), bucket: finding.action.bucket }),
      description: choice === 'owner-only' ? t('ownerOnlyDescription') : t('sharedDescription'),
    });
    if (!ok) return;
    setApplying(true);
    try {
      await onApply(finding, choice);
    } finally {
      setApplying(false);
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(finding.fixSql);
      toast.success(t('sqlCopied'));
    } catch {
      toast.error(tCopy('failedClipboard'));
    }
  }

  return (
    <li className="space-y-3 rounded-lg border p-4">
      <div className="flex flex-wrap items-start gap-2">
        <SeverityBadge severity={finding.severity} />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">{finding.title}</p>
          <p className="break-all font-mono text-xs text-muted-foreground">{finding.entity}</p>
        </div>
      </div>
      <p className="text-sm text-muted-foreground">{finding.detail}</p>
      {onApply && finding.action?.kind === 'storage_policy' && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium text-muted-foreground">{t('setRule')}</span>
          {finding.action.choices.map((choice) => (
            <Button
              key={choice}
              variant="outline"
              size="sm"
              className="h-7 px-2"
              disabled={applying}
              onClick={() => void applyChoice(choice)}
            >
              {applying ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Shield className="mr-1.5 h-3.5 w-3.5" />}
              {ruleLabel(choice)}
            </Button>
          ))}
        </div>
      )}
      <div className="rounded-md border bg-muted/40">
        <div className="flex items-center justify-between gap-2 border-b px-3 py-1.5">
          <span className="text-xs font-medium text-muted-foreground">{t('suggested')}</span>
          <div className="flex items-center gap-1">
            {applicable && (
              <Button variant="outline" size="sm" className="h-7 px-2" onClick={apply} disabled={applying}>
                {applying ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Shield className="mr-1.5 h-3.5 w-3.5" />} {t('apply')}
              </Button>
            )}
            <Button variant="ghost" size="sm" className="h-7 px-2" onClick={copy}>
              <Copy className="mr-1.5 h-3.5 w-3.5" /> {t('copy')}
            </Button>
          </div>
        </div>
        <pre className="overflow-x-auto whitespace-pre px-3 py-2 font-mono text-xs">{finding.fixSql}</pre>
      </div>
      {finding.docsHint && <p className="text-xs text-muted-foreground">{finding.docsHint}</p>}
    </li>
  );
}

function RuleGroup({
  group,
  filter,
  onApply,
}: {
  group: AdvisorFindingGroup;
  filter: string;
  onApply?: (f: AdvisorFinding, choice?: string) => Promise<void>;
}) {
  const t = useTranslations('advisors.group');
  const tCopy = useTranslations('common.copy');
  const q = filter.trim().toLowerCase();
  const shown = q
    ? group.findings.filter((f) => `${f.entity} ${f.detail}`.toLowerCase().includes(q))
    : group.findings;
  if (q && shown.length === 0) return null;
  const countLabel = group.capped ? `${ADVISOR_RULE_LIMIT}+` : String(group.findings.length);

  async function copyAll() {
    try {
      await navigator.clipboard.writeText(shown.map((f) => f.fixSql).join('\n\n'));
      toast.success(t('copiedAll', { count: shown.length }));
    } catch {
      toast.error(tCopy('failedClipboard'));
    }
  }

  return (
    <details className="rounded-lg border" open={group.findings.length <= 3 || !!q}>
      <summary className="flex cursor-pointer flex-wrap items-center gap-2 px-4 py-3 text-sm font-medium">
        <SeverityBadge severity={group.severity} />
        <span className="min-w-0 flex-1">{group.title}</span>
        <span className="rounded-xs bg-muted px-2 py-0.5 text-xs font-normal text-muted-foreground">
          {q ? t('shownOf', { shown: shown.length, total: countLabel }) : countLabel}
        </span>
      </summary>
      <div className="space-y-3 border-t p-4">
        {group.capped && (
          <p className="text-xs text-warning-text">
            {t('capped', { limit: ADVISOR_RULE_LIMIT })}
          </p>
        )}
        <Button variant="outline" size="sm" className="h-7" onClick={copyAll}>
          <Copy className="mr-1.5 h-3.5 w-3.5" /> {t('copyAll', { count: shown.length })}
        </Button>
        <ul className="space-y-3">
          {shown.map((f) => (
            <FindingCard key={f.id} finding={f} onApply={onApply} />
          ))}
        </ul>
      </div>
    </details>
  );
}

/**
 * Security and performance advisors (#218): a read-only scan of the project
 * database. Fixes are shown to copy into the SQL editor; only the fixes canApplyFix allows
 * (a single statement that tightens access) can also be run from here, after a confirmation.
 */
export function ProjectAdvisorsPanel({ projectId }: { projectId: string }) {
  const t = useTranslations('advisors');
  const tErrors = useTranslations('errors');
  const tRules = useTranslations('advisorRules');
  const { project } = useProject();
  const [report, setReport] = useState<AdvisorReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<{ failure: unknown } | null>(null);
  const [filter, setFilter] = useState('');
  const groupsByCategory = useMemo(() => {
    const out: Record<string, AdvisorFindingGroup[]> = {};
    const findings = (report?.findings ?? []).map((f) => localizeFinding(f, tRules));
    for (const { key } of CATEGORIES) {
      out[key] = groupFindingsByRule(findings.filter((f) => f.category === key));
    }
    return out;
  }, [report, tRules]);
  const isNoSql = project?.databaseType === 'NOSQL';

  const load = useCallback(
    async (refresh = false) => {
      if (refresh) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        setReport(await api.projects.advisors(projectId, { refresh }));
      } catch (err) {
        setError({ failure: err });
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [projectId],
  );

  // The translators are read through a ref, so that a new one does not remake the callbacks below.
  const text = useRef({ t, tErrors });
  text.current = { t, tErrors };

  // One-click fixes (canApplyFix): run the single statement, then scan again so the finding goes away.
  const applyFix = useCallback(
    async (finding: AdvisorFinding, choice?: string) => {
      try {
        if (finding.action?.kind === 'storage_policy') {
          // #320: a private bucket without a rule gets the rule the user picked.
          if (choice !== 'owner-only' && choice !== 'owner-write' && choice !== 'authenticated-read') return;
          await api.storage.setPolicy(projectId, finding.action.bucket, choice);
          toast.success(text.current.t('finding.ruleSet', { bucket: finding.action.bucket }));
        } else {
          await api.sql.execute(projectId, finding.fixSql);
          toast.success(text.current.t('finding.fixed', { entity: finding.entity }));
        }
        await load(true);
      } catch (err) {
        toast.error(errorText(err, text.current.tErrors, { fallback: text.current.t('finding.notRun') }));
      }
    },
    [projectId, load],
  );

  useEffect(() => {
    if (isNoSql) {
      setLoading(false);
      return;
    }
    void load();
  }, [load, isNoSql]);

  return (
    <>
    <PageHeader
      title={t('title')}
      description={
        <>
          <p>
            {t('intro')}
          </p>
          {report && <p className="mt-1 text-caption font-normal">{t('lastScanned', { time: formatDateTime(report.generatedAt) })}</p>}
        </>
      }
      actions={
        !isNoSql && (
          <Button size="sm" variant="outline" onClick={() => load(true)} disabled={loading || refreshing}>
            {refreshing ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <RefreshCw className="mr-2 h-4 w-4" />}
            {t('refresh')}
          </Button>
        )
      }
    />
    <section className="space-y-4 rounded-md border bg-card p-4 sm:p-6" aria-label={t('findingsLabel')}>

      {isNoSql ? (
        <p className="rounded-lg border p-4 text-sm text-muted-foreground">
          {t('documentDatabase')}
        </p>
      ) : loading ? (
        <div className="flex items-center gap-2 py-10 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> {t('scanning')}
        </div>
      ) : error ? (
        <div className="space-y-3 rounded-lg border border-destructive/40 p-4 text-sm">
          <p className="text-destructive">{errorText(error.failure, tErrors, { fallback: t('scanFailed') })}</p>
          <Button size="sm" variant="outline" onClick={() => load(true)}>
            {t('tryAgain')}
          </Button>
        </div>
      ) : report && report.findings.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-lg border py-10 text-center">
          <CheckCircle2 className="h-6 w-6 text-success-text" />
          <p className="text-sm font-medium">{t('noIssues')}</p>
          <p className="text-xs text-muted-foreground">{t('noIssuesHint')}</p>
        </div>
      ) : report ? (
        <div className="space-y-6">
          <input
            type="search"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder={t('filterPlaceholder')}
            aria-label={t('filterLabel')}
            className="h-9 w-full rounded-md border bg-background px-3 text-sm"
          />
          {CATEGORIES.map(({ key, icon: Icon }) => {
            const items = report.findings.filter((f) => f.category === key);
            return (
              <div key={key} className="space-y-3">
                <h3 className="flex items-center gap-2 text-sm font-semibold">
                  <Icon className="h-4 w-4" /> {t(`category.${key}`)}
                  <span className="rounded-xs bg-muted px-2 py-0.5 text-xs font-normal text-muted-foreground">
                    {groupsByCategory[key].some((g) => g.capped) ? `${items.length}+` : items.length}
                  </span>
                </h3>
                {items.length === 0 ? (
                  <p className="text-xs text-muted-foreground">{t('noCategoryIssues', { category: key })}</p>
                ) : (
                  <div className="space-y-3">
                    {groupsByCategory[key].map((g) => (
                      <RuleGroup key={g.ruleId} group={g} filter={filter} onApply={applyFix} />
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ) : null}

      {report && report.skippedRules.length > 0 && (
        <p className="text-xs text-muted-foreground">
          {t('skipped', { checks: skippedChecks(report.skippedRules, t, tRules) })}
        </p>
      )}
    </section>
    </>
  );
}
