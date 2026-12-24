'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Copy, Loader2, RefreshCw, Timer } from 'lucide-react';
import { errorText } from '@/lib/i18n/error-text';
import { copyText } from '@/lib/copy-text';
import { api } from '@/lib/api';
import type { SlowQueryReport } from '@/lib/advisors';
import { useProject } from '@/contexts/project-context';
import { Button } from '@/components/ui/button';
import { formatFixed } from '@/lib/billing-format';
import { formatDateTime } from '@/lib/format';

const ENABLE_SQL = 'CREATE EXTENSION IF NOT EXISTS pg_stat_statements;';

function ms(v: number): string {
  return v >= 1000 ? `${formatFixed(v / 1000, 2)} s` : `${formatFixed(v, v < 10 ? 2 : 0)} ms`;
}

const copy = (text: string, done: string) => copyText(text, done);

/**
 * Slow queries: the statements with the highest mean time, read from
 * pg_stat_statements. Read-only; enabling the extension is a statement to copy.
 */
export function ProjectSlowQueriesPanel({ projectId }: { projectId: string }) {
  const t = useTranslations('advisors.slow');
  const tErrors = useTranslations('errors');
  const { project } = useProject();
  const [report, setReport] = useState<SlowQueryReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ failure: unknown } | null>(null);
  // The platform's own statements (session setup, catalog reads) are hidden by default (#359).
  const [includePlatform, setIncludePlatform] = useState(false);
  const isNoSql = project?.databaseType === 'NOSQL';

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setReport(await api.projects.slowQueries(projectId, { includePlatform }));
    } catch (err) {
      setError({ failure: err });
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
    <section className="space-y-4 rounded-md border bg-card p-4 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 text-base font-semibold">
            <Timer className="h-4 w-4" /> {t('title')}
          </h2>
          <p className="text-xs text-muted-foreground">
            {t('intro')}
          </p>
          {report?.available && (
            <p className="mt-1 text-xs text-muted-foreground">
              {t('read', { time: formatDateTime(report.generatedAt) })}
              {report.statsResetAt ? t('since', { time: formatDateTime(report.statsResetAt) }) : ''}
              {!includePlatform && report.hiddenPlatformQueries
                ? t('hidden', { count: String(report.hiddenPlatformQueries) })
                : ''}
            </p>
          )}
          <label className="mt-1 inline-flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
            <input
              type="checkbox"
              checked={includePlatform}
              onChange={(e) => setIncludePlatform(e.target.checked)}
            />
            {t('showPlatform')}
          </label>
        </div>
        <Button size="sm" variant="outline" onClick={() => load()} disabled={loading}>
          {loading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <RefreshCw className="mr-2 h-4 w-4" />}
          {t('refresh')}
        </Button>
      </div>

      {loading && !report ? (
        <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> {t('loading')}
        </div>
      ) : error ? (
        <p className="rounded-lg border border-destructive/40 p-4 text-sm text-destructive">{errorText(error.failure, tErrors, { fallback: t('loadFailed') })}</p>
      ) : report && !report.available ? (
        <div className="space-y-3 rounded-lg border p-4 text-sm">
          <p className="text-muted-foreground">{t('unavailable', { reason: report.reason, hint: report.hint, sql: ENABLE_SQL })}</p>
          {report.reason === 'not_installed' && (
            <div className="rounded-md border bg-muted/40">
              <div className="flex items-center justify-between gap-2 border-b px-3 py-1.5">
                <span className="text-xs font-medium text-muted-foreground">{t('runInEditor')}</span>
                <Button variant="ghost" size="sm" className="h-7 px-2" onClick={() => copy(ENABLE_SQL, t('sqlCopied'))}>
                  <Copy className="mr-1.5 h-3.5 w-3.5" /> {t('copy')}
                </Button>
              </div>
              <pre className="overflow-x-auto whitespace-pre px-3 py-2 font-mono text-xs">{ENABLE_SQL}</pre>
            </div>
          )}
        </div>
      ) : report && report.queries.length === 0 ? (
        <p className="rounded-lg border p-4 text-sm text-muted-foreground">
          {t('empty')}
        </p>
      ) : report ? (
        <ul className="space-y-3">
          {report.queries.map((q, i) => (
            <li key={q.queryId ?? i} className="space-y-2 rounded-lg border p-4">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                <span className="font-medium text-foreground">{t('avg', { time: ms(q.meanMs) })}</span>
                <span>{t('max', { time: ms(q.maxMs) })}</span>
                <span>{t('total', { time: ms(q.totalMs) })}</span>
                <span>{t('calls', { count: q.calls })}</span>
                <span>{t('rows', { count: q.rows })}</span>
              </div>
              <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded-md border bg-muted/40 px-3 py-2 font-mono text-xs">
                {q.query}
              </pre>
              <Button variant="ghost" size="sm" className="h-7 px-2" onClick={() => copy(q.query, t('queryCopied'))}>
                <Copy className="mr-1.5 h-3.5 w-3.5" /> {t('copyQuery')}
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
