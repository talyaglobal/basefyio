'use client';

import { useTranslations } from 'next-intl';
import { CheckCircle2, ClipboardCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { formatNumber } from '@/lib/format';
import type { FirestoreCollectionInfo, MigrationProposal } from '@/lib/types';
import { formatBytes, formatDuration, summarizeProposal, unitKey } from '@/lib/firestore-migration';

/**
 * The proposal of a document migration, in the Target pane: what each selected collection becomes, the fields seen
 * in a sample, what will not come across, and a rough size and time. Start stays off until it is approved; any
 * change to the selection asks for approval again (the parent resets `approved`).
 */
export function MigrationProposalPanel({
  proposal,
  collections,
  selected,
  approved,
  onApprove,
  disabled,
}: {
  proposal: MigrationProposal;
  collections: readonly FirestoreCollectionInfo[];
  selected: ReadonlySet<string>;
  approved: boolean;
  onApprove: () => void;
  disabled?: boolean;
}) {
  const t = useTranslations('migration.proposal');
  const tMigration = useTranslations('migration');
  const summary = summarizeProposal(proposal, collections, selected);
  const units = proposal.units.filter((u) => selected.has(unitKey(u.source)));
  const estimate = [
    t('collections', { count: summary.collections }),
    summary.documents != null ? t('documents', { count: summary.documents }) : null,
    summary.bytes != null ? t('size', { size: formatBytes(summary.bytes) }) : null,
    summary.seconds != null ? t('time', { time: formatDuration(summary.seconds, tMigration) }) : null,
  ].filter(Boolean);

  return (
    <section aria-labelledby="mig-proposal-h" className="space-y-3 rounded-md border px-3 py-2.5 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <h4 id="mig-proposal-h" className="font-medium">
          {t('title')}
        </h4>
        <span className="text-xs text-muted-foreground">{t('estimated', { estimate: estimate.join(' · ') })}</span>
      </div>

      {units.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t('selectOne')}</p>
      ) : (
        <ul className="max-h-56 space-y-1 overflow-y-auto pr-1">
          {units.map((u) => (
            <li key={u.source}>
              <details className="rounded-sm px-1 py-0.5 text-xs hover:bg-hover">
                <summary className="cursor-pointer">
                  <code>{u.source}</code>
                  <span aria-hidden> → </span>
                  <span className="sr-only">{t('becomes')}</span>
                  <code className="font-medium text-foreground">{u.target}</code>
                  {u.parent && (
                    <span className="text-muted-foreground">{t('parent', { path: u.parent.path })}</span>
                  )}
                </summary>
                {u.fields.length === 0 ? (
                  <p className="mt-1 pl-4 text-muted-foreground">{t('noSample')}</p>
                ) : (
                  <ul className="mt-1 space-y-0.5 pl-4 text-muted-foreground">
                    {u.fields.slice(0, 12).map((f) => (
                      <li key={f.path}>
                        <code className="text-foreground">{f.path}</code>: {f.types.join(' | ')}
                        {f.references ? ` → ${f.references}` : ''}
                        {f.presence < 1 ? t('presence', { percent: Math.round(f.presence * 100) }) : ''}
                      </li>
                    ))}
                    {u.fields.length > 12 && <li>{t('moreFields', { count: u.fields.length - 12 })}</li>}
                  </ul>
                )}
              </details>
            </li>
          ))}
        </ul>
      )}

      {proposal.notMigrated.length > 0 && (
        <div className="space-y-1 rounded-md border border-warning-border bg-warning-subtle px-3 py-2 text-xs text-warning-text">
          <p className="font-medium">{t('notMigrated')}</p>
          <ul className="list-disc space-y-0.5 pl-4">
            {proposal.notMigrated.map((e, i) => (
              <li key={`${e.kind}-${e.name ?? ''}-${i}`}>
                {e.name ? <><code>{e.name}</code>: </> : null}
                {e.reason}
              </li>
            ))}
          </ul>
        </div>
      )}

      {proposal.notes && proposal.notes.length > 0 && (
        <ul className="list-disc space-y-0.5 pl-4 text-xs text-muted-foreground">
          {proposal.notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      )}

      <div className="flex flex-wrap items-center gap-2" aria-live="polite">
        {approved ? (
          <p className="flex items-center gap-1.5 text-xs text-success-text">
            <CheckCircle2 className="h-3.5 w-3.5" aria-hidden />
            {t('approved')}
          </p>
        ) : (
          <Button type="button" size="sm" variant="outline" disabled={disabled || units.length === 0} onClick={onApprove}>
            <ClipboardCheck aria-hidden />
            {t('approve')}
          </Button>
        )}
      </div>
    </section>
  );
}
