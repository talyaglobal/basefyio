'use client';

import Link from 'next/link';
import { CreditCard } from 'lucide-react';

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
  return (
    <div role="alert" className="mb-4 flex flex-wrap items-center gap-3 rounded-xl border border-destructive/50 bg-destructive/10 p-4">
      <CreditCard className="h-5 w-5 shrink-0 text-destructive" />
      <div className="min-w-0 flex-1 text-sm">
        <p className="font-semibold text-foreground">A payment card is required{organizationName ? ` for ${organizationName}` : ''}</p>
        <p className="text-muted-foreground">
          Every plan except Free needs a card on file. Until one is added, the dashboard stays on billing for this
          organization. Your projects and APIs keep running.
          {canAddCard ? '' : ' Ask the organization owner to add a card.'}
        </p>
      </div>
      {canAddCard && (
        <Link href={`${billingPath}?addCard=1`} className="rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground">
          Add card
        </Link>
      )}
    </div>
  );
}
