import Link from 'next/link';
import { ChevronRight } from 'lucide-react';

/** PageHeader: breadcrumb (caption) · title (one h1) · description (1 line) · actions (≤1 primary) · optional tabs below. */
export function PageHeader({ breadcrumb, title, badge, description, actions, tabs }: {
  breadcrumb?: { label: string; href?: string }[]; title: React.ReactNode; badge?: React.ReactNode; description?: React.ReactNode; actions?: React.ReactNode; tabs?: React.ReactNode;
}) {
  return (
    <header className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-1">
          {breadcrumb && (
            <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 text-caption font-normal text-muted-foreground">
              {breadcrumb.map((b, i) => i < breadcrumb.length - 1
                ? <span key={i} className="flex items-center gap-1.5">{b.href ? <Link href={b.href} className="hover:text-foreground">{b.label}</Link> : b.label}<ChevronRight className="size-3" aria-hidden /></span>
                : <span key={i} aria-current="page" className="text-foreground">{b.label}</span>)}
            </nav>
          )}
          <div className="flex flex-wrap items-center gap-2.5"><h1 className="text-display text-foreground">{title}</h1>{badge}</div>
          {description && <p className="text-body-sm text-muted-foreground">{description}</p>}
        </div>
        {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
      </div>
      {tabs}
    </header>
  );
}
