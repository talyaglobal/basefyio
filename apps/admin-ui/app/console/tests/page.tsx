'use client';

import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { CheckCircle2, ChevronDown, ChevronRight, ListChecks, PlayCircle, XCircle } from 'lucide-react';
import { api } from '@/lib/api';
import { errorText } from '@/lib/i18n/error-text';
import { formatDuration, groupBySprint, type TestLabOverview, type TestRunDetail } from '@/lib/test-lab';
import { PageHeader, StatCard, Panel, Spinner, ErrorState, RefreshFailed, Meter, th, td, thRight, tdRight } from '@/components/console/ui';
import { formatCount, formatDateTime } from '@/components/console/format';
import { useTimeAgo } from '@/components/console/console-time';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DataTable } from '@/components/ui/table';

const STATUS_VARIANT: Record<string, 'success' | 'danger' | 'warning' | 'neutral'> = {
  passed: 'success',
  fixed: 'success',
  failed: 'danger',
  running: 'warning',
  blocked: 'warning',
};

function Status({ value }: { value: string }) {
  const t = useTranslations('consoleTests');
  const key = `status.${value}` as 'status.passed';
  return <Badge variant={STATUS_VARIANT[value] ?? 'neutral'}>{t.has(key) ? t(key) : value.charAt(0).toUpperCase() + value.slice(1)}</Badge>;
}


/** Root console, Tests: what is planned per sprint, and every recorded run with its failures. */
export default function ConsoleTestsPage() {
  const t = useTranslations('consoleTests');
  const tErrors = useTranslations('errors');
  const tDuration = useTranslations('consoleTests.duration');
  const timeAgo = useTimeAgo();
  const spent = (r: { startedAt: string; finishedAt: string }) => formatDuration(Date.parse(r.finishedAt) - Date.parse(r.startedAt), tDuration);
  const [data, setData] = useState<TestLabOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [openRun, setOpenRun] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await api.console.tests());
      setError(null);
    } catch (err) {
      setError(errorText(err, tErrors, { fallback: t('loadFailed') }));
    }
  }, [t, tErrors]);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 30_000);
    return () => clearInterval(t);
  }, [load]);

  const sprints = useMemo(() => groupBySprint(data?.cases ?? []), [data]);

  if (error && !data) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!data) return <Spinner />;

  const last = data.runs[0];
  const done = sprints.reduce((n, s) => n + s.done, 0);

  return (
    <div className="space-y-6">
      <PageHeader
        title={t('title')}
        description={t('description')}
        actions={<Button variant="outline" size="sm" onClick={() => void load()}>{t('refresh')}</Button>}
      />

      <RefreshFailed message={error} onRetry={() => void load()} />

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label={t('stats.lastRun')} icon={PlayCircle} value={last ? timeAgo(last.startedAt) : t('stats.noneYet')} hint={last?.label} />
        <StatCard label={t('columns.passed')} icon={CheckCircle2} value={last ? formatCount(last.passed) : '—'} hint={last ? t('stats.skipped', { count: last.skipped }) : undefined} tone={last && !last.failed ? 'good' : 'default'} />
        <StatCard label={t('columns.failed')} icon={XCircle} value={last ? formatCount(last.failed) : '—'} hint={last?.version ? t('stats.version', { version: last.version }) : undefined} tone={last?.failed ? 'bad' : 'default'} />
        <StatCard label={t('stats.plannedDone')} icon={ListChecks} value={`${done} / ${data.cases.length}`} hint={t('stats.sprints', { count: sprints.length })} />
      </div>

      <Panel title={t('runs.title')} description={t('runs.description')} flush>
        {data.runs.length === 0 ? (
          <p className="p-4 text-sm text-muted-foreground">{t('runs.empty')}</p>
        ) : (
          <DataTable caption={t('runs.caption')} className="rounded-none border-0 max-lg:[&>table]:min-w-[44rem]">
            <thead className="border-b">
              <tr>
                <th className={th}>{t('columns.run')}</th>
                <th className={th}>{t('columns.result')}</th>
                <th className={th}>{t('columns.where')}</th>
                <th className={thRight}>{t('columns.passed')}</th>
                <th className={thRight}>{t('columns.failed')}</th>
                <th className={thRight}>{t('columns.skipped')}</th>
                <th className={thRight}>{t('columns.took')}</th>
                <th className={th}>{t('columns.started')}</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {data.runs.map((r) => {
                const open = openRun === r.id;
                const Chevron = open ? ChevronDown : ChevronRight;
                return (
                  <Fragment key={r.id}>
                    <tr>
                      <td className={td}>
                        <Button variant="ghost" size="sm" aria-expanded={open} onClick={() => setOpenRun(open ? null : r.id)} className="-ml-2 h-auto whitespace-normal py-1 text-left">
                          <Chevron className="h-4 w-4 shrink-0" aria-hidden />
                          {r.label}
                        </Button>
                        <div className="pl-5 text-xs text-muted-foreground">{[r.version && `v${r.version}`, r.commitSha?.slice(0, 8), r.branch].filter(Boolean).join(' · ')}</div>
                      </td>
                      <td className={td}><Status value={r.status} /></td>
                      <td className={td}>{r.environment}</td>
                      <td className={tdRight}>{formatCount(r.passed)}</td>
                      <td className={tdRight}>{formatCount(r.failed)}</td>
                      <td className={tdRight}>{formatCount(r.skipped)}</td>
                      <td className={tdRight}>{spent(r)}</td>
                      <td className={td}>{formatDateTime(r.startedAt)}</td>
                    </tr>
                    {open && (
                      <tr>
                        <td colSpan={8} className="bg-muted/30 p-4"><RunDetail id={r.id} /></td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </DataTable>
        )}
      </Panel>

      {sprints.map((s) => (
        <Panel
          key={s.name}
          title={s.name}
          description={s.failed ? t('sprint.progressFailed', { done: s.done, total: s.cases.length, failed: s.failed }) : t('sprint.progress', { done: s.done, total: s.cases.length })}
          actions={<Meter value={s.done / s.cases.length} className="mt-2 w-40" />}
          flush
        >
          <DataTable caption={s.name} className="rounded-none border-0 max-lg:[&>table]:min-w-[44rem]">
            <thead className="border-b">
              <tr>
                <th className={th}>{t('columns.check')}</th>
                <th className={th}>{t('columns.area')}</th>
                <th className={th}>{t('columns.proves')}</th>
                <th className={th}>{t('columns.status')}</th>
                <th className={th}>{t('columns.result')}</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {s.cases.map((c) => (
                <tr key={c.id}>
                  <td className={`${td} whitespace-nowrap`}><code>{c.id}</code></td>
                  <td className={td}>{c.area}</td>
                  <td className={`${td} min-w-64`}>
                    <div>{c.title}</div>
                    {c.expected && <div className="text-xs text-muted-foreground">{c.expected}</div>}
                  </td>
                  <td className={td}><Status value={c.status} /></td>
                  <td className={`${td} min-w-64 text-muted-foreground`}>
                    {c.note || '—'}
                    {c.commitSha && <code className="ml-1 text-xs">{c.commitSha.slice(0, 8)}</code>}
                  </td>
                </tr>
              ))}
            </tbody>
          </DataTable>
        </Panel>
      ))}
    </div>
  );
}

function RunDetail({ id }: { id: string }) {
  const t = useTranslations('consoleTests');
  const tErrors = useTranslations('errors');
  const tDuration = useTranslations('consoleTests.duration');
  const [run, setRun] = useState<TestRunDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    setError(null);
    api.console.testRun(id).then(setRun, (err) => setError(errorText(err, tErrors, { fallback: t('runs.loadFailed') })));
  }, [id, t, tErrors]);
  useEffect(load, [load]);

  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!run) return <Spinner />;
  return (
    <ul className="space-y-3">
      {run.suites.map((s) => (
        <li key={s.id} className="text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <Status value={s.status} />
            <span className="font-medium">{s.title}</span>
            <span className="text-xs tabular-nums text-muted-foreground">
              {t('suiteSummary', { passed: s.passed, failed: s.failed, skipped: s.skipped, duration: formatDuration(s.durationMs, tDuration) })}
            </span>
          </div>
          {s.failures.map((f, i) => (
            <details key={`f${i}`} className="ml-4 mt-2 rounded-md border bg-card p-2">
              <summary className="cursor-pointer">{f.name}</summary>
              {f.message && <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap text-xs text-muted-foreground">{f.message}</pre>}
            </details>
          ))}
          {s.flaky.map((f, i) => (
            <p key={`k${i}`} className="ml-4 mt-1 text-xs text-muted-foreground">{t('flaky', { name: f.name })}</p>
          ))}
        </li>
      ))}
    </ul>
  );
}
