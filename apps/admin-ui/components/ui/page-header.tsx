import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { cn } from '@/lib/utils';

/**
 * PageHeader: the one page title block of the dashboard. Breadcrumb (caption) · title (the page's
 * one h1, display face 24/32 weight 600) · description (13/20) · actions on the right · optional
 * tabs below. The title column takes the free space (min-w-0 + flex-1), so a long name wraps
 * instead of truncating, and the actions stay together on the right. Beside an open side panel the
 * column can get so narrow that they move below the title, rather than squeezing it letter by letter.
 */
export function PageHeader({ breadcrumb, title, badge, description, actions, tabs, icon, className }: {
  breadcrumb?: { label: string; href?: string }[];
  title: React.ReactNode;
  badge?: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  tabs?: React.ReactNode;
  /** A small frameless icon before the title (optional). */
  icon?: React.ReactNode;
  className?: string;
}) {
  const t = useTranslations('common.ui');
  return (
    <header className={cn('flex flex-col gap-4', className)}>
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-start sm:justify-between sm:gap-x-4">
        <div className="flex min-w-0 flex-1 flex-col gap-1 sm:basis-64">
          {breadcrumb && (
            <nav aria-label={t('breadcrumb')} className="flex items-center gap-1.5 text-caption font-normal text-muted-foreground">
              {breadcrumb.map((b, i) => i < breadcrumb.length - 1
                ? <span key={i} className="flex items-center gap-1.5">{b.href ? <Link href={b.href} className="hover:text-foreground">{b.label}</Link> : b.label}<ChevronRight className="size-3" aria-hidden /></span>
                : <span key={i} aria-current="page" className="text-foreground">{b.label}</span>)}
            </nav>
          )}
          <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
            {icon && <span className="inline-flex shrink-0 text-muted-foreground [&_svg]:size-5" aria-hidden>{icon}</span>}
            <h1 className="min-w-0 break-words font-display text-title-lg tracking-normal text-foreground">{title}</h1>
            {badge}
          </div>
          {description && <div className="text-body-sm text-muted-foreground">{description}</div>}
        </div>
        {actions && <div className="flex max-w-full shrink-0 flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {tabs}
    </header>
  );
}
