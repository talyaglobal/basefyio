'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useImportProgress } from '@/lib/import-progress-context';
import { useServerTexts } from '@/lib/i18n/use-server-texts';
import {
  Database,
  CheckCircle2,
  AlertTriangle,
  X,
  Loader2,
  Maximize2,
  Minus,
  ChevronUp,
} from 'lucide-react';

export function ImportProgressToast() {
  const t = useTranslations('common.importToast');
  const { activeImport, dismiss, modalShowingImport, setModalShowingImport, onReopenModal } = useImportProgress();
  const serverTexts = useServerTexts(!!activeImport);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [minimized, setMinimized] = useState(false);

  useEffect(() => {
    if (activeImport && (activeImport.status === 'completed' || activeImport.status === 'failed')) {
      setMinimized(false);
      timerRef.current = setTimeout(dismiss, 8000);
      return () => {
        if (timerRef.current) clearTimeout(timerRef.current);
      };
    }
  }, [activeImport?.status, dismiss]);

  useEffect(() => {
    if (!activeImport) setMinimized(false);
  }, [activeImport]);

  if (!activeImport || modalShowingImport) return null;

  const isRunning = activeImport.status === 'running';
  const isCompleted = activeImport.status === 'completed';
  const isFailed = activeImport.status === 'failed';
  const canClose = !isRunning;
  const r = activeImport.result;
  const completedWithIssues =
    isCompleted &&
    !!r &&
    (r.warnings.length > 0 ||
      r.database.failedTables.length > 0 ||
      r.auth.skipped > 0);

  function handleOpenModal() {
    if (onReopenModal) {
      setModalShowingImport(true);
      onReopenModal();
    }
  }

  if (minimized && isRunning) {
    return (
      <div className="fixed bottom-4 right-4 z-[9999] animate-in slide-in-from-bottom-4 fade-in duration-300">
        <div
          className="flex items-center gap-2 rounded-full border bg-background/95 px-3 py-2 cursor-pointer hover:border-link transition-colors"
          onClick={() => setMinimized(false)}
        >
          <Loader2 className="h-3.5 w-3.5 text-muted-foreground animate-spin shrink-0" />
          <span className="text-xs font-medium tabular-nums transition-opacity duration-500">{activeImport.percent}%</span>
          {activeImport.strategy && (
            <span className="text-xs font-semibold text-muted-foreground transition-opacity duration-500">
              {activeImport.strategy}
            </span>
          )}
          <span className="text-xs text-muted-foreground truncate max-w-[120px]">
            {activeImport.projectName}
          </span>
          <ChevronUp className="h-3 w-3 text-muted-foreground shrink-0" />
        </div>
      </div>
    );
  }

  return (
    <div className="fixed bottom-4 right-4 z-[9999] animate-in slide-in-from-bottom-4 fade-in duration-300">
      <div
        className={`
          w-80 rounded-md border transition-colors
          ${isCompleted ? 'bg-success-subtle/95 border-success-border' : ''}
          ${isFailed ? 'bg-danger-subtle/95 border-danger-border' : ''}
          ${isRunning ? 'bg-background/95 border-border' : ''}
          ${onReopenModal && isRunning ? 'cursor-pointer hover:border-link' : ''}
        `}
        onClick={isRunning ? handleOpenModal : undefined}
      >
        <div className="p-3">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              {isRunning && <Loader2 className="h-4 w-4 text-muted-foreground animate-spin shrink-0" />}
              {isCompleted && !completedWithIssues && (
                <CheckCircle2 className="h-4 w-4 text-success-text shrink-0" />
              )}
              {completedWithIssues && (
                <AlertTriangle className="h-4 w-4 text-warning-text shrink-0" />
              )}
              {isFailed && <AlertTriangle className="h-4 w-4 text-danger-text shrink-0" />}
              <span className="text-sm font-medium truncate">
                {isRunning && t('running')}
                {isCompleted && (completedWithIssues ? t('finishedWithIssues') : t('complete'))}
                {isFailed && t('failed')}
              </span>
            </div>
            <div className="flex items-center gap-1">
              {isRunning && onReopenModal && (
                <button
                  onClick={(e) => { e.stopPropagation(); handleOpenModal(); }}
                  className="text-muted-foreground hover:text-foreground transition-colors shrink-0 p-0.5"
                  title={t('open')}
                >
                  <Maximize2 className="h-3.5 w-3.5" />
                </button>
              )}
              {isRunning && (
                <button
                  onClick={(e) => { e.stopPropagation(); setMinimized(true); }}
                  className="text-muted-foreground hover:text-foreground transition-colors shrink-0 p-0.5"
                  title={t('minimize')}
                >
                  <Minus className="h-3.5 w-3.5" />
                </button>
              )}
              {canClose && (
                <button
                  onClick={(e) => { e.stopPropagation(); dismiss(); }}
                  className="text-muted-foreground hover:text-foreground transition-colors shrink-0 p-0.5"
                  title={t('dismiss')}
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>

          <div className="mt-1.5 flex items-center gap-2">
            <Database className="h-3 w-3 text-muted-foreground shrink-0" />
            <span className="text-xs text-muted-foreground truncate">
              {activeImport.projectName}
            </span>
          </div>

          {isRunning && (
            <>
              <div className="flex items-center gap-1.5 mt-1.5 min-w-0">
                <p className="text-xs text-muted-foreground truncate transition-opacity duration-500">
                  {serverTexts.text(activeImport.detail, activeImport.detailCode)}
                </p>
                {activeImport.strategy && (
                  <span
                    key={activeImport.strategy}
                    className="shrink-0 rounded bg-info-subtle px-1 py-px text-xs font-semibold text-info-text animate-in fade-in duration-500"
                  >
                    {activeImport.strategy}
                  </span>
                )}
              </div>
              <div className="mt-2 w-full bg-muted rounded-full h-1.5 overflow-hidden">
                <div
                  className="h-full bg-primary rounded-full transition-[width] duration-[800ms] ease-out"
                  style={{ width: `${activeImport.percent}%` }}
                />
              </div>
              {onReopenModal && (
                <p className="text-xs text-muted-foreground mt-1.5 text-center">
                  {t('clickToOpen')}
                </p>
              )}
            </>
          )}

          {isCompleted && activeImport.result && (
            <>
              <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-success-text">
                <span>{t('tables', { count: activeImport.result.database.tables })}</span>
                <span>
                  {t('usersAdded', { count: activeImport.result.auth.users })}
                  {activeImport.result.auth.passwords
                    ? t('passwordsKept', { count: activeImport.result.auth.passwords })
                    : ''}
                </span>
                <span>{t('files', { count: activeImport.result.storage.objects })}</span>
              </div>
              {(() => {
                const differing =
                  activeImport.result.tables?.filter((row) => row.rowCountMismatch).length ?? 0;
                return differing > 0 ? (
                  <p className="mt-1 text-xs text-warning-text">
                    {t('differ', { count: differing })}
                  </p>
                ) : null;
              })()}
              {activeImport.result.warnings.length > 0 && (
                <div className="mt-2 rounded-md border border-warning-border bg-warning-subtle/90 p-2">
                  <p className="text-xs font-medium text-warning-text">
                    {t('warnings', { count: activeImport.result.warnings.length })}
                  </p>
                  <ul
                    className="mt-1 max-h-32 space-y-1 overflow-y-auto text-xs text-warning-text"
                    aria-label={t('warningsLabel')}
                  >
                    {serverTexts.report(activeImport.result).warnings.map((line, i) => (
                      <li key={i} className="flex gap-1.5 break-words border-b border-warning-border pb-1 last:border-0">
                        <span className="shrink-0 font-mono text-xs opacity-70">
                          {i + 1}.
                        </span>
                        <span>{line}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {(activeImport.result.database.failedTables.length > 0 ||
                activeImport.result.auth.skipped > 0) &&
                activeImport.result.warnings.length === 0 && (
                  <p className="mt-2 text-xs text-warning-text">
                    {activeImport.result.database.failedTables.length > 0 && (
                      <span className="block">
                        {t('tablesNotImported', { tables: activeImport.result.database.failedTables.join(', ') })}
                      </span>
                    )}
                    {activeImport.result.auth.skipped > 0 && (
                      <span className="mt-1 block">
                        {t('usersSkipped', { count: activeImport.result.auth.skipped })}
                      </span>
                    )}
                  </p>
                )}
            </>
          )}

          {isFailed && (
            <p className="text-xs text-danger-text mt-1.5 line-clamp-2">
              {serverTexts.text(activeImport.error ?? '', activeImport.errorCode)}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
