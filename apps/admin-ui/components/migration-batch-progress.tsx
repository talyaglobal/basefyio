import { CheckCircle2, Clock, Info, Layers, Loader2, MinusCircle, XCircle } from 'lucide-react';
import { batchProgressText, batchSizeText, type BatchItem, type BatchNoun, type BatchState } from '@/lib/migration-batch';
import type { ListedDatabase } from '@/lib/types';

const STATUS_TEXT: Record<BatchItem['status'], string> = {
  waiting: 'Waiting',
  validating: 'Testing',
  running: 'Running',
  done: 'Done',
  failed: 'Failed',
  cancelled: 'Not run',
};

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
  return (
    <div className="space-y-2 rounded-md border p-3" aria-live="polite">
      <p className="flex items-center gap-2 text-sm font-medium">
        <Layers className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
        {documents ? `All collections of every picked ${noun} are copied` : `All tables of every picked ${noun} are copied`}
      </p>
      <p className="text-xs text-muted-foreground">
        {batchSizeText(databases, noun)}. Each {noun} becomes its own project, so {databases.length} new projects are
        created and migrated one after the other. Start tests each {noun} again just before it starts.
      </p>
      {documents && (
        <div role="note" className="flex gap-2 rounded-md border border-info-border bg-info-subtle px-3 py-2 text-xs text-info-text">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
          <p>
            The proposed layout is used for every collection of every {noun}, without a review; pick a {noun} on its own
            to review it. A {noun} that needs a review (over the size limit, or with collections that cannot be copied as
            they are) is not started, and the list says why.
          </p>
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
  return (
    <div className="space-y-2">
      <p className="text-sm font-medium tabular-nums" aria-live="polite">
        {batchProgressText(state)}
      </p>
      {running && (
        <div role="note" className="flex gap-2 rounded-md border border-info-border bg-info-subtle px-3 py-2 text-xs text-info-text">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
          <p>
            Keep this window open until the last {noun} ends: the next {noun} starts from here, after the one before it.
          </p>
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
                  {STATUS_TEXT[it.status]}
                  {it.status === 'running' && it.jobId ? ` · ${it.percent}%` : ''}
                  {it.status === 'done' && it.issues ? ` · ${it.issues} message${it.issues === 1 ? '' : 's'} in the console` : ''}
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
