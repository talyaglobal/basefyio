'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import type { ProjectSupabaseImportLog } from '@/lib/types';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ImportReconciliationTable } from '@/components/import-reconciliation-table';
import { onDemand } from '@/components/on-demand';
import {
  buildSupabaseImportIssuePrompt,
  dispatchbasefyioAiMessage,
} from '@/lib/basefyio-ai-events';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';
import {
  AlertTriangle,
  Database,
  HardDrive,
  RotateCcw,
  ScrollText,
  Shield,
  Sparkles,
} from 'lucide-react';
import { formatDateTime } from '@/lib/format';
import { useServerTexts } from '@/lib/i18n/use-server-texts';

// Opened from the row counts: its code and its texts come when it is first opened.
const RepairPrimaryKeysDialog = onDemand({
  load: () => import('@/components/repair-primary-keys-dialog').then((m) => m.RepairPrimaryKeysDialog),
  messages: { tableKeys: (locale) => import(`../messages/${locale}/tableKeys.json`) },
});

export interface ProjectImportLogCardProps {
  importLog: ProjectSupabaseImportLog;
  importLogFromBrowser: boolean;
  onReimport: () => void;
  projectId: string;
  projectName: string;
  /** Wider / taller log panel (overview & project logs page). */
  expandedLayout?: boolean;
  /**
   * Logs route: parent sets fixed height; card fills it and scrolls inside (no page-level scroll).
   * Omit outer max-height clamp when true.
   */
  fillParentHeight?: boolean;
  className?: string;
  /** Called after primary keys were added, so the parent can refetch the log. */
  onRepaired?: () => void;
}

function AiFixButton({
  prompt,
  className,
}: {
  prompt: string;
  className?: string;
}) {
  const t = useTranslations('importReport.card');
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className={cn(
        'h-7 shrink-0 gap-1 border-warning-border bg-background/80 text-xs hover:bg-warning-subtle/80',
        className,
      )}
      title={t('aiTitle')}
      onClick={() => {
        dispatchbasefyioAiMessage({ message: prompt, mode: 'ask', send: false });
        toast.message(t('aiToast'), { description: t('aiToastDescription') });
      }}
    >
      <Sparkles className="h-3 w-3 text-primary" />
      <span className="hidden sm:inline">{t('aiButton')}</span>
      <span className="sm:hidden">{t('aiButtonShort')}</span>
    </Button>
  );
}

export function ProjectImportLogCard({
  importLog,
  importLogFromBrowser,
  onReimport,
  projectId,
  projectName,
  expandedLayout = false,
  fillParentHeight = false,
  className,
  onRepaired,
}: ProjectImportLogCardProps) {
  const serverTexts = useServerTexts();
  const t = useTranslations('importReport.card');
  const hasIssues =
    importLog.warnings.length > 0 ||
    importLog.database.failedTables.length > 0 ||
    importLog.auth.skipped > 0;

  // The newest per-table report wins: a sync after the import knows more about
  // today's state than the import did. ISO timestamps compare as strings.
  const sync = importLog.lastSync;
  const showSync =
    !!sync?.tables?.length &&
    (!importLog.tables?.length || (sync.completedAt ?? '') > (importLog.completedAt ?? ''));
  const reconciliation = serverTexts.report(showSync ? sync! : importLog).tables ?? [];
  const [repairOpen, setRepairOpen] = useState(false);

  /** Dedicated logs page: cap height to viewport; embedded overview: compact scroll. */
  const listScroll = expandedLayout
    ? 'min-h-0 flex-1 overflow-y-auto pr-1'
    : 'max-h-56 overflow-y-auto';

  return (
    <div
      className={cn(
        'flex w-full min-w-0 max-w-full flex-col gap-4 overflow-x-hidden rounded-md border bg-card',
        expandedLayout &&
          fillParentHeight &&
          'min-h-0 flex-1 overflow-hidden',
        expandedLayout &&
          !fillParentHeight &&
          'max-h-[min(calc(100dvh-12rem),56rem)] min-h-0',
        !expandedLayout && 'rounded-lg p-5 shadow-none',
        expandedLayout && 'p-5',
        className,
      )}
    >
      <div className="flex shrink-0 flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
            <ScrollText className="h-4 w-4 shrink-0" />
            {t('title')}
          </div>
          {importLog.completedAt && (
            <p className="mt-1 text-xs text-muted-foreground">
              {t('completed', { date: formatDateTime(importLog.completedAt) })}
            </p>
          )}
          {importLogFromBrowser && (
            <p className="mt-1 text-xs text-warning-text">
              {t('fromBrowser')}
            </p>
          )}
        </div>
        <div className="flex min-w-0 shrink-0 flex-wrap items-center justify-end gap-2 sm:gap-3">
          <Badge variant="secondary" className="font-normal" href={`/dashboard/projects/${projectId}/tables`}>
            <Database className="mr-1 h-3 w-3" />
            {t('tables', { count: importLog.database.tables })}
          </Badge>
          <Badge variant="secondary" className="font-normal" href={`/dashboard/projects/${projectId}/auth`}>
            <Shield className="mr-1 h-3 w-3" />
            {t('usersAdded', { count: importLog.auth.users })}
            {importLog.auth.passwords ? t('passwordsKept', { count: importLog.auth.passwords }) : ''}
          </Badge>
          <Badge variant="secondary" className="font-normal" href={`/dashboard/projects/${projectId}/storage`}>
            <HardDrive className="mr-1 h-3 w-3" />
            {t('files', { count: importLog.storage.objects })}
          </Badge>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 text-xs"
            onClick={onReimport}
          >
            <RotateCcw className="mr-1.5 h-3 w-3" />
            {t('reimport')}
          </Button>
        </div>
      </div>

      <p className="shrink-0 text-xs text-muted-foreground">
        {t('rowsCopied', { count: importLog.database.rows })} &middot; {t('buckets', { count: importLog.storage.buckets })}
        {importLog.auth.skipped > 0 && (
          <>
            {' '}
            &middot; {t('authSkipped', { count: importLog.auth.skipped })}
          </>
        )}
      </p>

      {reconciliation.length > 0 && (
        <div className="shrink-0 space-y-1.5">
          <p className="text-xs font-medium text-muted-foreground">
            {showSync && sync?.completedAt
              ? t('rowCountsLastSync', { date: formatDateTime(sync.completedAt) })
              : t('rowCounts')}
          </p>
          <ImportReconciliationTable
            tables={reconciliation}
            compact={!expandedLayout}
            onRepairKeys={() => setRepairOpen(true)}
          />
          <RepairPrimaryKeysDialog
            open={repairOpen}
            onOpenChange={setRepairOpen}
            projectId={projectId}
            projectName={projectName}
            onRepaired={onRepaired}
          />
        </div>
      )}

      {hasIssues && (
        <div
          className={cn(
            'flex min-h-0 flex-col gap-3 rounded-lg border p-4',
            expandedLayout && 'min-h-0 flex-1 overflow-hidden',
            importLog.warnings.length > 0
              ? 'border-warning-border bg-warning-subtle'
              : 'border-border bg-muted/40',
          )}
        >
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
            <p
              className={cn(
                'text-xs font-medium',
                importLog.warnings.length > 0
                  ? 'text-warning-text'
                  : 'text-muted-foreground',
              )}
            >
              {importLog.warnings.length > 0 ? (
                <span className="inline-flex items-center gap-1.5">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  {t('warnings', { count: importLog.warnings.length })}
                </span>
              ) : (
                t('notes')
              )}
            </p>
          </div>

          {importLog.warnings.length === 0 && importLog.auth.skipped > 0 && (
            <div className="flex flex-wrap items-start justify-between gap-2 border-b border-border/60 pb-3">
              <p className="min-w-0 flex-1 text-xs text-muted-foreground">
                {t('authNotImported', { count: importLog.auth.skipped })}
              </p>
              <AiFixButton
                prompt={buildSupabaseImportIssuePrompt({
                  projectName,
                  projectId,
                  kind: 'auth_skipped',
                  // i18n-lint-disable-next-line -- part of the prompt sent to the AI model, not interface text
                  detail: `${importLog.auth.skipped} auth user(s) were skipped during Supabase import (already present in this project or without an email).`,
                })}
              />
            </div>
          )}

          {importLog.warnings.length === 0 && importLog.database.failedTables.length > 0 && (
            <div className="space-y-2">
              <p className="text-xs text-muted-foreground">
                {t('failedTables', { count: importLog.database.failedTables.length })}
              </p>
              <ul className="space-y-2 text-xs">
                {importLog.database.failedTables.map((table) => (
                  <li
                    key={table}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/80 bg-background/60 px-2 py-1.5 dark:bg-background/20"
                  >
                    <span className="min-w-0 break-all font-mono text-xs">{table}</span>
                    <AiFixButton
                      prompt={buildSupabaseImportIssuePrompt({
                        projectName,
                        projectId,
                        kind: 'failed_table',
                        detail: table,
                      })}
                    />
                  </li>
                ))}
              </ul>
            </div>
          )}

          {importLog.warnings.length > 0 && (
            <ul
              className={cn(
                'min-w-0 space-y-0 text-xs text-warning-text',
                listScroll,
              )}
              aria-label={t('messagesLabel')}
            >
              {importLog.warnings.map((line, i) => (
                <li
                  key={i}
                  className="flex gap-2 border-b border-warning-border py-2 last:border-0"
                >
                  <span className="shrink-0 pt-0.5 font-mono text-xs text-warning-text">
                    {i + 1}.
                  </span>
                  <div className="flex min-w-0 flex-1 flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-3">
                    <span className="min-w-0 max-w-full break-words leading-relaxed [overflow-wrap:anywhere]">
                      {serverTexts.line(line, importLog.textCodes)}
                    </span>
                    <AiFixButton
                      className="self-start sm:shrink-0"
                      prompt={buildSupabaseImportIssuePrompt({
                        projectName,
                        projectId,
                        kind: 'warning',
                        detail: line,
                        lineIndex: i + 1,
                      })}
                    />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
