'use client';

import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import type { TableReconciliation } from '@/lib/types';
import { Button } from '@/components/ui/button';
import { formatNumber } from '@/lib/format';
import { cn } from '@/lib/utils';
import { AlertTriangle, CheckCircle2, KeyRound, Minus } from 'lucide-react';

export function summarizeReconciliation(tables: TableReconciliation[]) {
  const mismatched = tables.filter((t) => t.rowCountMismatch).length;
  const keyless = tables.filter((t) => t.primaryKey === 'missing').length;
  const counted = tables.filter(
    (t) => t.sourceRows != null && t.sourceCountMethod !== 'rest-planned',
  ).length;
  const matching = tables.filter(
    (t) => t.sourceRows != null && t.sourceCountMethod !== 'rest-planned' && !t.rowCountMismatch,
  ).length;
  // Counted through the source's REST API and empty on both sides: under row-level
  // security the API sees no rows of such a table, so "0 = 0" proves nothing.
  const unverifiedEmpty = tables.filter(isUnverifiedEmpty).length;
  return { total: tables.length, mismatched, keyless, counted, matching, unverifiedEmpty };
}

function isUnverifiedEmpty(t: TableReconciliation): boolean {
  return (
    (t.sourceCountMethod === 'rest' || t.sourceCountMethod === 'rest-planned') &&
    t.sourceRows === 0 &&
    (t.destinationRows ?? 0) === 0
  );
}

type RowKind = 'mismatch' | 'estimated' | 'uncounted' | 'match';

function kindOf(t: TableReconciliation): RowKind {
  if (t.rowCountMismatch) return 'mismatch';
  if (t.sourceRows == null) return 'uncounted';
  if (t.sourceCountMethod === 'rest-planned') return 'estimated';
  return 'match';
}

/** Needs a person's attention: differs, keyless, or carries a note. */
function needsAttention(t: TableReconciliation): boolean {
  return t.rowCountMismatch || t.primaryKey === 'missing' || !!t.note;
}

const rank: Record<RowKind, number> = { mismatch: 0, uncounted: 1, estimated: 2, match: 3 };

export interface ImportReconciliationTableProps {
  tables: TableReconciliation[];
  /** Tighter rows and matching tables folded away by default. */
  compact?: boolean;
  /** Offered when a table has no primary key. */
  onRepairKeys?: () => void;
  className?: string;
}

/**
 * Table by table: what the source holds, what was sent, what is here.
 *
 * Differences come first, then tables without a key, then everything that
 * matched — folded away by default when there are many, since a long list of
 * green rows hides the one that matters.
 */
export function ImportReconciliationTable({
  tables,
  compact = false,
  onRepairKeys,
  className,
}: ImportReconciliationTableProps) {
  const t = useTranslations('importReport.table');
  const summary = useMemo(() => summarizeReconciliation(tables), [tables]);
  const sorted = useMemo(
    () =>
      [...tables].sort((a, b) => {
        const attention = Number(needsAttention(b)) - Number(needsAttention(a));
        if (attention !== 0) return attention;
        const k = rank[kindOf(a)] - rank[kindOf(b)];
        if (k !== 0) return k;
        return a.table.localeCompare(b.table);
      }),
    [tables],
  );
  const foldable = compact || tables.length > 15;
  const [showAll, setShowAll] = useState(!foldable);
  const visible = showAll ? sorted : sorted.filter(needsAttention);
  const hidden = sorted.length - visible.length;

  return (
    <div className={cn('min-w-0 space-y-2', className)}>
      <div
        className={cn(
          'overflow-auto rounded-lg border',
          compact ? 'max-h-64' : 'max-h-80',
        )}
      >
        <table className={cn('w-full text-left text-xs', !compact && 'min-w-[32rem]')}>
          <thead className="sticky top-0 bg-muted/60 text-xs text-muted-foreground">
            <tr>
              <th className="px-3 py-2 font-medium">{t('table')}</th>
              <th className="px-3 py-2 text-right font-medium">{t('source')}</th>
              <th className="px-3 py-2 text-right font-medium">{t('imported')}</th>
              <th className="px-3 py-2 text-right font-medium">{t('here')}</th>
              <th className="px-3 py-2 font-medium">{t('status')}</th>
              <th className="px-3 py-2 font-medium">{t('key')}</th>
            </tr>
          </thead>
          <tbody>
            {visible.length === 0 && (
              <tr>
                <td colSpan={6} className="px-3 py-3 text-center text-muted-foreground">
                  {summary.unverifiedEmpty > 0 ? t('unverified', { count: summary.unverifiedEmpty }) : t('allMatch')}
                </td>
              </tr>
            )}
            {visible.map((row) => {
              const kind = kindOf(row);
              const diff =
                row.sourceRows != null && row.destinationRows != null
                  ? row.sourceRows - row.destinationRows
                  : null;
              return (
                <tr
                  key={row.table}
                  className={cn(
                    'border-t',
                    kind === 'mismatch' && 'bg-warning-subtle/70',
                  )}
                >
                  <td className="px-3 py-1.5 font-mono text-xs">
                    <span className="break-all">{row.table}</span>
                    {row.note && (
                      <span className="block max-w-xs truncate text-xs text-muted-foreground" title={row.note}>
                        {row.note}
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-1.5 text-right tabular-nums" title={t(sourceTitle(row))}>
                    {kind === 'estimated' ? `~${formatNumber(row.sourceRows)}` : formatNumber(row.sourceRows)}
                  </td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{formatNumber(row.importedRows)}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">{formatNumber(row.destinationRows)}</td>
                  <td className="px-3 py-1.5">
                    {kind === 'mismatch' && (
                      <span className="inline-flex items-center gap-1 text-warning-text">
                        <AlertTriangle className="h-3 w-3 shrink-0" />
                        {diff != null && diff > 0
                          ? t('missing', { count: diff })
                          : diff != null
                            ? t('extra', { count: Math.abs(diff) })
                            : t('differs')}
                      </span>
                    )}
                    {kind === 'match' && (
                      <span className="inline-flex items-center gap-1 text-success-text">
                        <CheckCircle2 className="h-3 w-3 shrink-0" />
                        {t('match')}
                      </span>
                    )}
                    {kind === 'estimated' && (
                      <span className="text-muted-foreground">{t('estimated')}</span>
                    )}
                    {kind === 'uncounted' && (
                      <span className="inline-flex items-center gap-1 text-muted-foreground">
                        <Minus className="h-3 w-3 shrink-0" />
                        {t('notCounted')}
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-1.5">
                    {row.primaryKey === 'present' && (
                      <span className="inline-flex items-center gap-1 text-muted-foreground" title={t('keyPresentTitle')}>
                        <KeyRound className="h-3 w-3 shrink-0" />
                        {t('keyYes')}
                      </span>
                    )}
                    {row.primaryKey === 'added' && (
                      <span className="inline-flex items-center gap-1 text-success-text" title={t('keyAddedTitle')}>
                        <KeyRound className="h-3 w-3 shrink-0" />
                        {t('keyAdded')}
                      </span>
                    )}
                    {row.primaryKey === 'missing' && (
                      <span className="inline-flex items-center gap-1 text-warning-text" title={t('keyMissingTitle')}>
                        <AlertTriangle className="h-3 w-3 shrink-0" />
                        {t('keyNone')}
                      </span>
                    )}
                    {row.primaryKey === 'unknown' && <span className="text-muted-foreground">—</span>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>
          {summary.counted > 0
            ? t(summary.unverifiedEmpty > 0 ? 'matchingUnverified' : 'matching', {
                matching: summary.matching,
                counted: summary.counted,
                unverified: summary.unverifiedEmpty,
              })
            : t('uncounted')}
          {summary.keyless > 0 && (
            <>
              {' '}
              &middot;{' '}
              <span className="text-warning-text">
                {t('keyless', { count: summary.keyless })}
              </span>
            </>
          )}
        </span>
        <span className="flex items-center gap-2">
          {foldable && hidden > 0 && (
            <button
              type="button"
              className="underline-offset-2 hover:underline"
              onClick={() => setShowAll(true)}
            >
              {t('showMatching', { count: hidden })}
            </button>
          )}
          {foldable && showAll && visible.length > 0 && hidden === 0 && sorted.some((t) => !needsAttention(t)) && (
            <button
              type="button"
              className="underline-offset-2 hover:underline"
              onClick={() => setShowAll(false)}
            >
              {t('hideMatching')}
            </button>
          )}
          {summary.keyless > 0 && onRepairKeys && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 gap-1 border-warning-border text-xs hover:bg-warning-subtle/80"
              onClick={onRepairKeys}
            >
              <KeyRound className="h-3 w-3" />
              {t('addKeys')}
            </Button>
          )}
        </span>
      </div>
    </div>
  );
}

/** The key of the sentence that says how the source was counted. */
function sourceTitle(t: TableReconciliation) {
  switch (t.sourceCountMethod) {
    case 'direct':
      return 'countedDirect';
    case 'rest':
      return 'countedRest';
    case 'rest-planned':
      return 'countedPlanned';
    default:
      return 'uncounted';
  }
}
