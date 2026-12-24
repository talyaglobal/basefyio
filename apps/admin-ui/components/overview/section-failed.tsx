import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';

/** One part of the page did not load: one quiet line there, the rest of the page as it is. */
export function SectionFailed({ text, onRetry }: { text: string; onRetry: () => void }) {
  const t = useTranslations('home');
  return (
    <div role="status" className="flex flex-wrap items-center gap-3 text-body-sm text-muted-foreground">
      {text}
      <Button variant="outline" size="sm" onClick={onRetry}>{t('retry')}</Button>
    </div>
  );
}
