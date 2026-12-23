import { useTranslations } from 'next-intl';
import { CheckCircle2, Clock, Info, Layers, Loader2, MinusCircle, XCircle } from 'lucide-react';
import { batchCounts, batchSizeText, type BatchItem, type BatchNoun, type BatchState } from '@/lib/migration-batch';
import type { ListedDatabase } from '@/lib/types';

function StatusIcon({ status }: { status: BatchItem['status'] }) {
  const cls = 'mt-0.5 h-4 w-4 shrink-0';
  switch (status) {
    case 'done':
      return <CheckCircle2 className={`${cls} text-success-text`} aria-hidden />;
    case 'failed':
      return <XCircle className={`${cls} text-danger-text`} aria-hidden />;
    case 'cancelled':
      return <MinusCircle className={`${cls} text-muted-foreground`} aria-hidden />;
    case 'waiting':
      return <Clock className={`${cls} text-muted-foreground`} aria-hidden />;
    default:
      return <Loader2 className={`${cls} animate-spin text-info-text`} aria-hidden />;
  }
}

/**
 * Before Start, in place of the table pick: a run over several databases copies every table of each (MongoDB and
 * Couchbase: every collection, with the proposed layout), into one new project per database, and this is the list of
 * the projects it will create.
 */
export function MigrationBatchPlan({
  databases,
  projectNames,
  noun = 'database',
  documents = false,
}: {
  databases: readonly ListedDatabase[];
  projectNames: readonly string[];
  noun?: BatchNoun;
  /** MongoDB and Couchbase: each database's proposal is used without a review. */
  documents?: boolean;
}) {
  const t = useTranslations('migration.batchPlan');
  const tSize = useTranslations('migration.batchSize');
  return (
    <div className="space-y-2 rounded-md border p-3" aria-live="polite">
      <p className="flex items-center gap-2 text-sm font-medium">
        <Layers className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
        {documents ? t('collections', { noun }) : t('tables', { noun })}
      </p>
      <p className="text-xs text-muted-foreground">
        {t('summary', { noun, size: batchSizeText(databases, tSize, noun), count: databases.length })}
      </p>
      {documents && (
        <div role="note" className="flex gap-2 rounded-md border border-info-border bg-info-subtle px-3 py-2 text-xs text-info-text">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
          <p>{t('noReview', { noun })}</p>
        </div>
      )}
      <ul className="max-h-48 space-y-0.5 overflow-y-auto text-xs">
        {databases.map((d, i) => (
          <li key={d.name} className="flex min-w-0 items-center gap-2">
            <span className="min-w-0 truncate text-muted-foreground">{d.name}</span>
            <span aria-hidden className="text-muted-foreground">→</span>
            <span className="min-w-0 truncate font-medium">{projectNames[i]}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A run over several databases while it goes on and after it ends: one line per database, and the overall count. */
export function MigrationBatchProgress({ state, running, noun = 'database' }: { state: BatchState; running: boolean; noun?: BatchNoun }) {
  const t = useTranslations('migration.batchProgress');
  const counts = batchCounts(state);
  // Separate figures in a row, not a sentence.
  const overall = [t('done', { done: counts.done, total: counts.total })];
  if (counts.failed) overall.push(t('failed', { count: counts.failed }));
  if (counts.cancelled) overall.push(t('notRun', { count: counts.cancelled }));
  return (
    <div className="space-y-2">
      <p className="text-sm font-medium tabular-nums" aria-live="polite">
        {overall.join(' · ')}
      </p>
      {running && (
        <div role="note" className="flex gap-2 rounded-md border border-info-border bg-info-subtle px-3 py-2 text-xs text-info-text">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
          <p>{t('keepOpen', { noun })}</p>
        </div>
      )}
      <ol className="max-h-56 space-y-1.5 overflow-y-auto">
        {state.items.map((it) => (
          <li key={it.database} className="flex min-w-0 gap-2 text-xs">
            <StatusIcon status={it.status} />
            <div className="min-w-0 flex-1 space-y-0.5">
              <p className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                <span className="min-w-0 break-words font-medium">{it.database}</span>
                <span className="text-muted-foreground">
                  {t(`status.${it.status}`)}
                  {it.status === 'running' && it.jobId ? ` · ${it.percent}%` : ''}
                  {it.status === 'done' && it.issues ? ` · ${t('messages', { count: it.issues })}` : ''}
                </span>
              </p>
              <p className="min-w-0 break-words text-muted-foreground">
                {it.status === 'done' && it.projectId ? (
                  <a href={`/dashboard/projects/${it.projectId}`} className="text-link underline underline-offset-2">
                    {it.projectName}
                  </a>
                ) : (
                  it.projectName
                )}
              </p>
              {it.error && <p className="min-w-0 break-words text-danger-text">{it.error}</p>}
              {it.note && <p className="min-w-0 break-words text-muted-foreground">{it.note}</p>}
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}
