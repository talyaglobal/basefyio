'use client';

import { useTranslations } from 'next-intl';
import { kindMeta } from '@/components/organization-kind';
import type { OrganizationKind } from '@/lib/types';
import { cn } from '@/lib/utils';

/** Apart from organization-kind.tsx: the header shows only the icon, and must not need these texts on every page. */
export function OrganizationKindBadge({ kind, className }: { kind?: OrganizationKind | null; className?: string }) {
  const t = useTranslations('organizations.kind');
  const meta = kindMeta(kind);
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-xs border bg-muted/40 px-2 py-0.5 text-xs font-medium text-muted-foreground',
        className,
      )}
    >
      <meta.icon className="h-3 w-3" aria-hidden="true" />
      {t(`${meta.value}.label`)}
    </span>
  );
}
