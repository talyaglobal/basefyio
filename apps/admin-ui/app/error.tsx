'use client';

import { useEffect } from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { useSkewRecovery } from '@/lib/use-skew-recovery';

/** Errors outside the dashboard (login, signup, console). A chunk of another release reloads once first. */
export default function RootError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const t = useTranslations('common.crash');
  const { reloading, retry } = useSkewRecovery(error, reset);

  useEffect(() => {
    console.error('[RootError]', error);
  }, [error]);

  if (reloading) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center text-sm text-muted-foreground" role="status">
        {t('updating')}
      </div>
    );
  }

  return (
    <div className="flex min-h-[50vh] flex-col items-center justify-center gap-4">
      <AlertTriangle className="h-10 w-10 text-warning-text" />
      <p className="text-sm text-muted-foreground">{t('message')}</p>
      <Button size="sm" onClick={retry}>
        <RotateCcw className="mr-1.5 h-3.5 w-3.5" />
        {t('retry')}
      </Button>
    </div>
  );
}
