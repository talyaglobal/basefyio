'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { errorText } from '@/lib/i18n/error-text';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { latestRequest } from '@/lib/latest-request';
import { api } from '@/lib/api';
import type { ColumnInfo } from '@/lib/types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Search, X } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Loader2 } from 'lucide-react';

export interface DuplicateCleanerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: string;
  tableName: string;
  schema?: string;
  columns: ColumnInfo[];
  onCompleted: () => void;
}

export function DuplicateCleanerDialog({
  open,
  onOpenChange,
  projectId,
  tableName,
  schema,
  columns,
  onCompleted,
}: DuplicateCleanerDialogProps) {
  const t = useTranslations('tableDedupe');
  const tErrors = useTranslations('errors');
  const [selectedCols, setSelectedCols] = useState<Set<string>>(new Set());
  const [previewCount, setPreviewCount] = useState<number | null>(null);
  const [previewCapped, setPreviewCapped] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [runLoading, setRunLoading] = useState(false);
  // Tables can have 60+ columns — without a filter, scrolling to a specific
  // key column is tedious. The filter is local-only (the column list is
  // already loaded; no API round-trip needed).
  const [colSearch, setColSearch] = useState('');

  const sortedColumns = useMemo(
    () => [...columns].sort((a, b) => a.name.localeCompare(b.name)),
    [columns],
  );
  const filteredColumns = useMemo(() => {
    const q = colSearch.trim().toLowerCase();
    if (!q) return sortedColumns;
    return sortedColumns.filter((c) => c.name.toLowerCase().includes(q));
  }, [sortedColumns, colSearch]);

  // The choice is made once per opening. A live refresh brings the columns again as a new list; it
  // must not put back columns the person took out, or drop the preview they are reading.
  const preparedFor = useRef<string | null>(null);
  const [previews] = useState(latestRequest);
  useEffect(() => {
    if (!open) {
      preparedFor.current = null;
      return;
    }
    if (columns.length === 0 || preparedFor.current === tableName) return;
    preparedFor.current = tableName;
    previews.next();
    setPreviewLoading(false);
    setPreviewCount(null);
    setPreviewCapped(false);
    setColSearch('');
    // A primary key is unique by definition, so keying on it always previews 0.
    // Start from "every other column match": rows that differ only by their key.
    const nonPk = columns.filter((c) => !c.isPrimary).map((c) => c.name);
    setSelectedCols(new Set(nonPk.length > 0 ? nonPk : columns.map((c) => c.name)));
  }, [open, tableName, columns, previews]);

  function toggleCol(name: string) {
    setSelectedCols((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
    // A count that is still on its way belongs to the columns chosen before.
    previews.next();
    setPreviewLoading(false);
    setPreviewCount(null);
    setPreviewCapped(false);
  }

  const keyList = useMemo(() => Array.from(selectedCols).sort(), [selectedCols]);

  async function runPreview() {
    if (keyList.length === 0) {
      toast.error(t('selectColumn'));
      return;
    }
    const isNewest = previews.next();
    setPreviewLoading(true);
    setPreviewCount(null);
    setPreviewCapped(false);
    try {
      const res = await api.projects.deduplicateTableRows(
        projectId,
        tableName,
        { keyColumns: keyList, preview: true },
        schema,
      );
      if (!isNewest()) return;
      setPreviewCount(res.rowsToDelete ?? 0);
      setPreviewCapped(Boolean(res.previewCapped));
    } catch (err: any) {
      if (isNewest()) toast.error(errorText(err, tErrors, { fallback: t('previewFailed') }));
    } finally {
      if (isNewest()) setPreviewLoading(false);
    }
  }

  async function runDeduplicate() {
    if (keyList.length === 0) {
      toast.error(t('selectColumn'));
      return;
    }
    if (
      !(await confirmDialog({
        title: t('remove'),
        description: t('confirm'),
        confirmText: t('remove'),
        destructive: true,
      }))
    ) {
      return;
    }
    setRunLoading(true);
    try {
      const res = await api.projects.deduplicateTableRows(
        projectId,
        tableName,
        { keyColumns: keyList, preview: false },
        schema,
      );
      const n = res.deleted ?? 0;
      toast.success(n === 0 ? t('none') : t('removed', { count: n }));
      onCompleted();
      onOpenChange(false);
    } catch (err: any) {
      toast.error(errorText(err, tErrors, { fallback: t('failed') }));
    } finally {
      setRunLoading(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg gap-0 overflow-hidden p-0 sm:max-w-lg">
        <DialogHeader className="border-b border-border px-6 py-4 text-left">
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription className="text-left leading-relaxed">
            {t.rich('description', {
              code: (chunks) => <code className="rounded bg-muted px-1 py-0.5 text-xs">{chunks}</code>,
            })}
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-[min(52vh,22rem)] space-y-3 overflow-y-auto px-6 py-4">
          <p className="text-sm font-medium text-foreground">
            {t.rich('table', {
              name: tableName,
              table: (chunks) => <span className="font-mono text-primary">{chunks}</span>,
            })}
          </p>
          <div className="space-y-2 rounded-lg border border-border bg-muted/20 p-3">
            <div className="flex items-center justify-between gap-3">
              <p className="text-xs font-medium text-muted-foreground">{t('keyColumns')}</p>
              {selectedCols.size > 0 ? (
                <span className="text-xs text-muted-foreground">
                  {t('selected', { count: selectedCols.size })}
                </span>
              ) : null}
            </div>
            <div className="relative">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
                aria-hidden
              />
              <Input
                value={colSearch}
                onChange={(e) => setColSearch(e.target.value)}
                placeholder={t('searchPlaceholder')}
                className="h-8 bg-background pl-8 pr-8 text-sm"
                aria-label={t('search')}
              />
              {colSearch.trim().length > 0 && (
                <button
                  type="button"
                  onClick={() => setColSearch('')}
                  className="absolute right-1.5 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
                  aria-label={t('clearSearch')}
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            <div className="flex flex-col gap-2">
              {filteredColumns.length === 0 ? (
                <p className="px-2 py-3 text-xs text-muted-foreground">
                  {t('noMatch', { search: colSearch })}
                </p>
              ) : (
                filteredColumns.map((col) => (
                  <label
                    key={col.name}
                    className="flex cursor-pointer items-start gap-3 rounded-md px-2 py-1.5 hover:bg-muted/60"
                  >
                    <input
                      type="checkbox"
                      className="mt-0.5 h-4 w-4 shrink-0 rounded border-input accent-primary"
                      checked={selectedCols.has(col.name)}
                      onChange={() => toggleCol(col.name)}
                    />
                    <span className="min-w-0 flex-1 text-sm">
                      <span className="font-mono font-medium">{col.name}</span>
                      <span className="ml-2 text-xs text-muted-foreground">{col.type}</span>
                      {col.isPrimary ? (
                        <span className="ml-2 text-xs font-semibold text-primary">
                          PK
                        </span>
                      ) : null}
                    </span>
                  </label>
                ))
              )}
            </div>
          </div>
        </div>
        {previewCount !== null ? (
          <p className="border-t border-border bg-muted/10 px-6 py-3 text-sm text-muted-foreground">
            {t.rich(previewCapped ? 'previewCapped' : 'previewCount', {
              count: previewCount,
              strong: (chunks) => <span className="font-medium text-foreground">{chunks}</span>,
            })}
          </p>
        ) : null}

        <DialogFooter className="flex flex-col gap-2 border-t border-border bg-muted/20 px-6 py-4 sm:flex-row sm:justify-end">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {t('cancel')}
          </Button>
          <Button
            type="button"
            variant="secondary"
            disabled={previewLoading || keyList.length === 0}
            onClick={() => void runPreview()}
          >
            {previewLoading ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                {t('previewing')}
              </>
            ) : (
              t('preview')
            )}
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={runLoading || keyList.length === 0}
            onClick={() => void runDeduplicate()}
          >
            {runLoading ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                {t('removing')}
              </>
            ) : (
              t('remove')
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
