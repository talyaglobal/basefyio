import { useTranslations } from 'next-intl';

export const Spinner = () => <div className="h-7 w-7 animate-spin rounded-full border-[3px] border-brand-border border-t-primary" />;

// A spinner centered in the area it fills (the page content), never in the corner of a shrunken box.
export function ContentLoader({ label }: { label?: string }) {
  const t = useTranslations('common');
  return (
    <div role="status" aria-label={label ?? t('loading')} className="flex min-h-[50vh] w-full flex-1 items-center justify-center">
      <Spinner />
    </div>
  );
}
