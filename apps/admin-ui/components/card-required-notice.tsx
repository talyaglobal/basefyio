'use client';

import Link from 'next/link';
import { CreditCard } from 'lucide-react';
import { useTranslations } from 'next-intl';

/** Shown, not dismissible, while the active organization's plan needs a card and none is saved. */
export function CardRequiredNotice({
  organizationName,
  canAddCard,
  billingPath,
}: {
  organizationName: string | null;
  canAddCard: boolean;
  billingPath: string;
}) {
  const t = useTranslations('shell.cardRequired');
  return (
    <div role="alert" className="mb-4 flex flex-wrap items-center gap-3 rounded-md border border-destructive/50 bg-destructive/10 p-4">
      <CreditCard className="h-5 w-5 shrink-0 text-destructive" />
      <div className="min-w-0 flex-1 text-sm">
        <p className="font-semibold text-foreground">{organizationName ? t('titleFor', { organization: organizationName }) : t('title')}</p>
        <p className="text-muted-foreground">
          {t(canAddCard ? 'description' : 'descriptionAskOwner')}
        </p>
      </div>
      {canAddCard && (
        <Link href={`${billingPath}?addCard=1`} className="rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground">
          {t('add')}
        </Link>
      )}
    </div>
  );
}
