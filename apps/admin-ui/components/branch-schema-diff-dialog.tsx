'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2 } from 'lucide-react';
import { errorText } from '@/lib/i18n/error-text';
import { api, type BranchSchemaDiff, type BranchSchemaDiffCategory } from '@/lib/api';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { formatDateTime } from '@/lib/format';

/** The categories in the order they are listed. */
const CATEGORIES = [
  'tables', 'columns', 'constraints', 'indexes', 'views', 'functions', 'triggers', 'policies', 'enums', 'extensions',
] as const satisfies readonly BranchSchemaDiffCategory[];

function Definition({ text }: { text: string }) {
  if (!text) return null;
  return (
    <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-all rounded bg-muted/60 p-2 font-mono text-xs">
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
  const t = useTranslations('branches.diff');
  const tErrors = useTranslations('errors');
  const [diff, setDiff] = useState<BranchSchemaDiff | null>(null);
  const [error, setError] = useState<{ failure: unknown } | null>(null);

  useEffect(() => {
    setDiff(null);
    setError(null);
    if (!branch) return;
    let cancelled = false;
    api.projects
      .branchSchemaDiff(projectId, branch.id)
      .then((d) => !cancelled && setDiff(d))
      .catch((failure) => !cancelled && setError({ failure }));
    return () => {
      cancelled = true;
    };
  }, [projectId, branch]);

  const categories = diff
    ? CATEGORIES.filter((c) => {
        const d = diff.categories[c];
        return d && d.added.length + d.removed.length + d.changed.length > 0;
      })
    : [];

  return (
    <Dialog open={!!branch} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t('title', { name: branch?.branchName ?? '' })}</DialogTitle>
          <DialogDescription>
            {t('description')}
          </DialogDescription>
        </DialogHeader>

        {error ? (
          <p className="rounded-md border border-danger-border bg-danger-subtle p-3 text-sm text-danger-text">
            {errorText(error.failure, tErrors, { fallback: t('failed') })}
          </p>
        ) : !diff ? (
          <div className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> {t('comparing')}
          </div>
        ) : diff.identical ? (
          <p className="rounded-md border p-4 text-sm">{t('identical')}</p>
        ) : (
          <div className="space-y-4 text-sm">
            <p className="text-xs text-muted-foreground">
              {t('summary', {
                added: String(diff.summary.added),
                removed: String(diff.summary.removed),
                changed: String(diff.summary.changed),
                time: formatDateTime(diff.comparedAt),
              })}
            </p>
            {categories.map((c) => {
              const d = diff.categories[c];
              return (
                <section key={c} className="space-y-2 rounded-lg border p-3">
                  <h3 className="font-semibold">{t(`category.${c}`)}</h3>
                  {d.added.map((o) => (
                    <div key={`a-${o.key}`}>
                      <p className="font-mono text-xs">
                        <span className="mr-2 rounded bg-success-subtle px-1.5 py-0.5 text-xs font-semibold text-success-text">
                          {t('branchOnly')}
                        </span>
                        {o.key}
                      </p>
                      <Definition text={o.definition} />
                    </div>
                  ))}
                  {d.removed.map((o) => (
                    <div key={`r-${o.key}`}>
                      <p className="font-mono text-xs">
                        <span className="mr-2 rounded bg-danger-subtle px-1.5 py-0.5 text-xs font-semibold text-danger-text">
                          {t('missing')}
                        </span>
                        {o.key}
                      </p>
                    </div>
                  ))}
                  {d.changed.map((o) => (
                    <div key={`c-${o.key}`}>
                      <p className="font-mono text-xs">
                        <span className="mr-2 rounded bg-warning-subtle px-1.5 py-0.5 text-xs font-semibold text-warning-text">
                          {t('changed')}
                        </span>
                        {o.key}
                      </p>
                      <p className="mt-1 text-xs text-muted-foreground">{t('thisProject')}</p>
                      <Definition text={o.parent} />
                      <p className="mt-1 text-xs text-muted-foreground">{t('branch')}</p>
                      <Definition text={o.branch} />
                    </div>
                  ))}
                  {d.truncated && <p className="text-xs text-muted-foreground">{t('truncated')}</p>}
                </section>
              );
            })}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
