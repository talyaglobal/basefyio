'use client';

import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { api, type BranchSchemaDiff, type BranchSchemaDiffCategory } from '@/lib/api';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { formatDateTime } from '@/lib/format';

const CATEGORY_LABELS: Record<BranchSchemaDiffCategory, string> = {
  tables: 'Tables',
  columns: 'Columns',
  constraints: 'Constraints',
  indexes: 'Indexes',
  views: 'Views',
  functions: 'Database functions',
  triggers: 'Triggers',
  policies: 'Policies',
  enums: 'Enums',
  extensions: 'Extensions',
};

function Definition({ text }: { text: string }) {
  if (!text) return null;
  return (
    <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-all rounded bg-muted/60 p-2 font-mono text-[11px]">
      {text}
    </pre>
  );
}

/**
 * Read-only schema comparison of a preview branch with its parent (#178): what the branch
 * added, what it lacks and what is defined differently, with each definition so a change
 * can be carried over by hand in the SQL editor. Nothing is applied from here.
 */
export function BranchSchemaDiffDialog({
  projectId,
  branch,
  onOpenChange,
}: {
  projectId: string;
  branch: { id: string; branchName: string } | null;
  onOpenChange: (open: boolean) => void;
}) {
  const [diff, setDiff] = useState<BranchSchemaDiff | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setDiff(null);
    setError(null);
    if (!branch) return;
    let cancelled = false;
    api.projects
      .branchSchemaDiff(projectId, branch.id)
      .then((d) => !cancelled && setDiff(d))
      .catch((err: any) => !cancelled && setError(err?.message || 'Could not compare the schemas'));
    return () => {
      cancelled = true;
    };
  }, [projectId, branch]);

  const categories = diff
    ? (Object.keys(CATEGORY_LABELS) as BranchSchemaDiffCategory[]).filter((c) => {
        const d = diff.categories[c];
        return d && d.added.length + d.removed.length + d.changed.length > 0;
      })
    : [];

  return (
    <Dialog open={!!branch} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Schema changes in &quot;{branch?.branchName}&quot;</DialogTitle>
          <DialogDescription>
            Compared with this project&apos;s current schema. Read only: nothing is applied. To carry a change over, run
            its definition in this project&apos;s SQL editor.
          </DialogDescription>
        </DialogHeader>

        {error ? (
          <p className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-900 dark:border-red-800 dark:bg-red-950/40 dark:text-red-200">
            {error}
          </p>
        ) : !diff ? (
          <div className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Comparing schemas…
          </div>
        ) : diff.identical ? (
          <p className="rounded-md border p-4 text-sm">The branch has the same schema as this project.</p>
        ) : (
          <div className="space-y-4 text-sm">
            <p className="text-xs text-muted-foreground">
              {diff.summary.added} only in the branch · {diff.summary.removed} only in this project ·{' '}
              {diff.summary.changed} changed · compared {formatDateTime(diff.comparedAt)}
            </p>
            {categories.map((c) => {
              const d = diff.categories[c];
              return (
                <section key={c} className="space-y-2 rounded-lg border p-3">
                  <h3 className="font-semibold">{CATEGORY_LABELS[c]}</h3>
                  {d.added.map((o) => (
                    <div key={`a-${o.key}`}>
                      <p className="font-mono text-xs">
                        <span className="mr-2 rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300">
                          Branch only
                        </span>
                        {o.key}
                      </p>
                      <Definition text={o.definition} />
                    </div>
                  ))}
                  {d.removed.map((o) => (
                    <div key={`r-${o.key}`}>
                      <p className="font-mono text-xs">
                        <span className="mr-2 rounded bg-red-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-red-800 dark:bg-red-900/40 dark:text-red-300">
                          Missing in branch
                        </span>
                        {o.key}
                      </p>
                    </div>
                  ))}
                  {d.changed.map((o) => (
                    <div key={`c-${o.key}`}>
                      <p className="font-mono text-xs">
                        <span className="mr-2 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-amber-800 dark:bg-amber-900/40 dark:text-amber-300">
                          Changed
                        </span>
                        {o.key}
                      </p>
                      <p className="mt-1 text-[11px] text-muted-foreground">This project</p>
                      <Definition text={o.parent} />
                      <p className="mt-1 text-[11px] text-muted-foreground">Branch</p>
                      <Definition text={o.branch} />
                    </div>
                  ))}
                  {d.truncated && <p className="text-xs text-muted-foreground">More differences are not listed.</p>}
                </section>
              );
            })}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
