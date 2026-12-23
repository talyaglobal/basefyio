'use client';

import { useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2, Maximize2 } from 'lucide-react';
import { useExportProgress } from '@/lib/export-progress-context';

export function ExportProgressToast() {
  const t = useTranslations('common.exportToast');
  const {
    activeExports,
    setModalShowingExport,
    onReopenModal,
  } = useExportProgress();

  const running = useMemo(
    () => activeExports.filter((x) => x.status === 'running'),
    [activeExports],
  );

  // Keep toast visible whenever there are running exports.
  // Some route transitions can leave modal visibility flag stale.
  if (running.length === 0) return null;

  const head = running[0];

  return (
    <div className="fixed bottom-4 right-4 z-[9999] w-[340px] rounded-md border bg-background/95 p-3 shadow-float">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-semibold">{t('title')}</p>
          <p className="text-xs text-muted-foreground">
            {t('count', { count: running.length })}
          </p>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
            onClick={() => {
              setModalShowingExport(true);
              onReopenModal?.();
            }}
            title={t('open')}
          >
            <Maximize2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div className="mt-2 space-y-1.5">
        {running.slice(0, 4).map((x) => (
          <div key={x.jobId} className="flex items-center gap-2 rounded-md border px-2 py-1.5">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate text-xs font-medium">{x.projectName}</span>
            <span className="text-xs text-muted-foreground tabular-nums">
              {x.progress?.percent ?? 0}%
            </span>
          </div>
        ))}
        {running.length > 4 && (
          <p className="text-xs text-muted-foreground">{t('more', { count: String(running.length - 4) })}</p>
        )}
      </div>

      <button
        type="button"
        className="mt-2 w-full rounded-md border px-2 py-1.5 text-xs hover:bg-accent"
        onClick={() => {
          setModalShowingExport(true);
          onReopenModal?.();
        }}
      >
        {t('show')}
      </button>

      <p className="mt-1 text-center text-xs text-muted-foreground">
        {t('current', { name: head.projectName })}
      </p>
    </div>
  );
}

