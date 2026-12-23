import { useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';
import { isBeta } from '@/lib/release-stage';

/**
 * The small neutral "beta" label that sits next to every mark only when the stage
 * is explicitly beta (NEXT_PUBLIC_RELEASE_STAGE=beta at build time). The default
 * is ga, and then this renders nothing. Never wraps, and announced to screen readers as
 * a release note rather than read out as part of the name.
 */
export function BetaBadge({ className, tone = 'brand' }: { className?: string; tone?: 'brand' | 'dark' }) {
  const t = useTranslations('common.beta');
  if (!isBeta()) return null;
  return (
    <span
      aria-label={t('label')}
      className={cn(
        'inline-flex h-5 shrink-0 items-center rounded-xs border px-1.5 text-caption capitalize whitespace-nowrap align-middle',
        tone === 'brand'
          ? 'border-neutral-border bg-neutral-subtle text-muted-foreground'
          : 'border-background/20 bg-background/10 text-background',
        className,
      )}
    >
      {t('badge')}
    </span>
  );
}
