'use client';

import { useTranslations } from 'next-intl';
import { DeckPage } from '@/components/console/deck/deck-page';

// The investor deck has no built-in content: it is confidential, so it lives only in the
// root-only ManagementDoc `deck-investor`, never in the public repository or the bundle.
export default function ConsoleInvestorPresentationPage() {
  const text = useTranslations('consoleDecks.investor');
  return (
    <DeckPage
      slug="deck-investor"
      title={text('title')}
      description={text('description')}
      emptyHint={text('emptyHint')}
    />
  );
}
