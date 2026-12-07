'use client';

import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Copy, Loader2, RefreshCw, Timer } from 'lucide-react';
import { api } from '@/lib/api';
import type { SlowQueryReport } from '@/lib/advisors';
import { useProject } from '@/contexts/project-context';
import { Button } from '@/components/ui/button';
import { formatDateTime } from '@/lib/format';

const ENABLE_SQL = 'CREATE EXTENSION IF NOT EXISTS pg_stat_statements;';

function ms(v: number): string {
  return v >= 1000 ? `${(v / 1000).toFixed(2)} s` : `${v.toFixed(v < 10 ? 2 : 0)} ms`;
}

async function copy(text: string, done: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(done);
  } catch {
    toast.error('Could not copy to the clipboard');
  }
}

/**
 * Slow queries: the statements with the highest mean time, read from
 * pg_stat_statements. Read-only; enabling the extension is a statement to copy.
 */
export function ProjectSlowQueriesPanel({ projectId }: { projectId: string }) {
  const { project } = useProject();
  const [report, setReport] = useState<SlowQueryReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // The platform's own statements (session setup, catalog reads) are hidden by default (#359).
  const [includePlatform, setIncludePlatform] = useState(false);
  const isNoSql = project?.databaseType === 'NOSQL';

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setReport(await api.projects.slowQueries(projectId, { includePlatform }));
    } catch (err: any) {
      setError(err?.message || 'Could not read query statistics');
    } finally {
      setLoading(false);
    }
  }, [projectId, includePlatform]);

  useEffect(() => {
    if (isNoSql) {
      setLoading(false);
      return;
    }
    void load();
  }, [load, isNoSql]);

  if (isNoSql) return null;

  return (
    <section className="space-y-4 rounded-xl border bg-card p-4 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 text-base font-semibold">
            <Timer className="h-4 w-4" /> Slow queries
          </h2>
          <p className="text-xs text-muted-foreground">
            The statements with the highest average run time in this database, from pg_stat_statements.
          </p>
          {report?.available && (
            <p className="mt-1 text-xs text-muted-foreground">
              Read {formatDateTime(report.generatedAt)}
              {report.statsResetAt ? ` · statistics collected since ${formatDateTime(report.statsResetAt)}` : ''}
              {!includePlatform && report.hiddenPlatformQueries
                ? ` · ${report.hiddenPlatformQueries} platform statement(s) hidden`
                : ''}
            </p>
          )}
          <label className="mt-1 inline-flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
            <input
              type="checkbox"
              checked={includePlatform}
              onChange={(e) => setIncludePlatform(e.target.checked)}
            />
            Show platform statements (session setup, catalog reads by the dashboard and the API)
          </label>
        </div>
        <Button size="sm" variant="outline" onClick={() => load()} disabled={loading}>
          {loading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <RefreshCw className="mr-2 h-4 w-4" />}
          Refresh
        </Button>
      </div>

      {loading && !report ? (
        <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> Reading query statistics…
        </div>
      ) : error ? (
        <p className="rounded-lg border border-destructive/40 p-4 text-sm text-destructive">{error}</p>
      ) : report && !report.available ? (
        <div className="space-y-3 rounded-lg border p-4 text-sm">
          <p className="text-muted-foreground">{report.hint}</p>
          {report.reason === 'not_installed' && (
            <div className="rounded-md border bg-muted/40">
              <div className="flex items-center justify-between gap-2 border-b px-3 py-1.5">
                <span className="text-xs font-medium text-muted-foreground">Run in the SQL editor</span>
                <Button variant="ghost" size="sm" className="h-7 px-2" onClick={() => copy(ENABLE_SQL, 'SQL copied')}>
                  <Copy className="mr-1.5 h-3.5 w-3.5" /> Copy
                </Button>
              </div>
              <pre className="overflow-x-auto whitespace-pre px-3 py-2 font-mono text-xs">{ENABLE_SQL}</pre>
            </div>
          )}
        </div>
      ) : report && report.queries.length === 0 ? (
        <p className="rounded-lg border p-4 text-sm text-muted-foreground">
          No statements recorded yet. Run some queries and refresh.
        </p>
      ) : report ? (
        <ul className="space-y-3">
          {report.queries.map((q, i) => (
            <li key={q.queryId ?? i} className="space-y-2 rounded-lg border p-4">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                <span className="font-medium text-foreground">avg {ms(q.meanMs)}</span>
                <span>max {ms(q.maxMs)}</span>
                <span>total {ms(q.totalMs)}</span>
                <span>{q.calls.toLocaleString()} calls</span>
                <span>{q.rows.toLocaleString()} rows</span>
              </div>
              <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded-md border bg-muted/40 px-3 py-2 font-mono text-xs">
                {q.query}
              </pre>
              <Button variant="ghost" size="sm" className="h-7 px-2" onClick={() => copy(q.query, 'Query copied')}>
                <Copy className="mr-1.5 h-3.5 w-3.5" /> Copy query
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
