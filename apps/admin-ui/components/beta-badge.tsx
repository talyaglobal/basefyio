import { cn } from '@/lib/utils';
import { isBeta, RELEASE_LABEL } from '@/lib/release-stage';

/**
 * The small neutral "beta" label that sits next to every mark while the product is
 * in beta. One switch removes every one of them: NEXT_PUBLIC_RELEASE_STAGE=ga
 * at build time. Never wraps, and announced to screen readers as
 * a release note rather than read out as part of the name.
 */
export function BetaBadge({ className, tone = 'brand' }: { className?: string; tone?: 'brand' | 'dark' }) {
  if (!isBeta()) return null;
  return (
    <span
      aria-label="beta release"
      className={cn(
        'inline-flex h-5 shrink-0 items-center rounded-xs border px-1.5 text-caption capitalize whitespace-nowrap align-middle',
        tone === 'brand'
          ? 'border-neutral-border bg-neutral-subtle text-muted-foreground'
          : 'border-background/20 bg-background/10 text-background',
        className,
      )}
    >
      {RELEASE_LABEL}
    </span>
  );
}
