'use client';

import { useEffect } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { AlertTriangle, RotateCcw } from 'lucide-react';
import { useSkewRecovery } from '@/lib/use-skew-recovery';

export default function ProjectError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const t = useTranslations('common.crash');
  const tProject = useTranslations('projectShell');
  // A chunk of another release (a deploy happened while the tab was open) reloads once.
  const { reloading, retry } = useSkewRecovery(error, reset);

  useEffect(() => {
    console.error('[ProjectError]', error);
  }, [error]);

  if (reloading) {
    return (
      <div data-tour-block className="flex h-64 items-center justify-center text-sm text-muted-foreground" role="status">
        {t('updating')}
      </div>
    );
  }

  return (
    <div data-tour-block className="flex h-64 flex-col items-center justify-center gap-4">
      <AlertTriangle className="h-10 w-10 text-warning-text" />
      <p className="text-sm text-muted-foreground">
        {tProject('crashed')}
      </p>
      <div className="flex gap-2">
        <Button size="sm" onClick={retry}>
          <RotateCcw className="mr-1.5 h-3.5 w-3.5" />
          {t('retry')}
        </Button>
      </div>
    </div>
  );
}
