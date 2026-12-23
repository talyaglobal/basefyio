'use client';

import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { CheckCircle2, ChevronDown, ChevronRight, ListChecks, PlayCircle, XCircle } from 'lucide-react';
import { api } from '@/lib/api';
import { formatDuration, groupBySprint, type TestLabOverview, type TestRunDetail } from '@/lib/test-lab';
import { PageHeader, StatCard, Panel, Spinner, ErrorState, RefreshFailed, Meter, th, td, thRight, tdRight } from '@/components/console/ui';
import { formatCount, formatDateTime, timeAgo } from '@/components/console/format';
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
  return <Badge variant={STATUS_VARIANT[value] ?? 'neutral'}>{value.charAt(0).toUpperCase() + value.slice(1)}</Badge>;
}

const spent = (r: { startedAt: string; finishedAt: string }) => formatDuration(Date.parse(r.finishedAt) - Date.parse(r.startedAt));

/** Root console, Tests: what is planned per sprint, and every recorded run with its failures. */
export default function ConsoleTestsPage() {
  const [data, setData] = useState<TestLabOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [openRun, setOpenRun] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await api.console.tests());
      setError(null);
    } catch (err: any) {
      setError(err?.message || 'Could not load the test results');
    }
  }, []);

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
        title="Tests"
        description="Planned checks by sprint and every recorded test run. Refreshes every 30 seconds."
        actions={<Button variant="outline" size="sm" onClick={() => void load()}>Refresh</Button>}
      />

      <RefreshFailed message={error} onRetry={() => void load()} />

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Last run" icon={PlayCircle} value={last ? timeAgo(last.startedAt) : 'None yet'} hint={last?.label} />
        <StatCard label="Passed" icon={CheckCircle2} value={last ? formatCount(last.passed) : '—'} hint={last ? `${formatCount(last.skipped)} skipped` : undefined} tone={last && !last.failed ? 'good' : 'default'} />
        <StatCard label="Failed" icon={XCircle} value={last ? formatCount(last.failed) : '—'} hint={last?.version ? `Version ${last.version}` : undefined} tone={last?.failed ? 'bad' : 'default'} />
        <StatCard label="Planned checks done" icon={ListChecks} value={`${done} / ${data.cases.length}`} hint={`${sprints.length} sprints`} />
      </div>

      <Panel title="Runs" description="Newest first. Open a run to see its suites and failures." flush>
        {data.runs.length === 0 ? (
          <p className="p-4 text-sm text-muted-foreground">No run has been recorded yet.</p>
        ) : (
          <DataTable caption="Test runs" className="rounded-none border-0">
            <thead className="border-b">
              <tr>
                <th className={th}>Run</th>
                <th className={th}>Result</th>
                <th className={th}>Where</th>
                <th className={thRight}>Passed</th>
                <th className={thRight}>Failed</th>
                <th className={thRight}>Skipped</th>
                <th className={thRight}>Took</th>
                <th className={th}>Started</th>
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
          description={`${s.done} of ${s.cases.length} done${s.failed ? `, ${s.failed} failed` : ''}`}
          actions={<Meter value={s.done / s.cases.length} className="mt-2 w-40" />}
          flush
        >
          <DataTable caption={s.name} className="rounded-none border-0">
            <thead className="border-b">
              <tr>
                <th className={th}>Check</th>
                <th className={th}>Area</th>
                <th className={th}>What it proves</th>
                <th className={th}>Status</th>
                <th className={th}>Result</th>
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
  const [run, setRun] = useState<TestRunDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    setError(null);
    api.console.testRun(id).then(setRun, (err: any) => setError(err?.message || 'Could not load this run'));
  }, [id]);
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
              {s.passed} passed, {s.failed} failed, {s.skipped} skipped · {formatDuration(s.durationMs)}
            </span>
          </div>
          {s.failures.map((f, i) => (
            <details key={`f${i}`} className="ml-4 mt-2 rounded-md border bg-card p-2">
              <summary className="cursor-pointer">{f.name}</summary>
              {f.message && <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap text-xs text-muted-foreground">{f.message}</pre>}
            </details>
          ))}
          {s.flaky.map((f, i) => (
            <p key={`k${i}`} className="ml-4 mt-1 text-xs text-muted-foreground">Passed on the second try: {f.name}</p>
          ))}
        </li>
      ))}
    </ul>
  );
}
