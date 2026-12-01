'use client';

import { DeckPage } from '@/components/console/deck/deck-page';

// The investor deck has no built-in content: it is confidential, so it lives only in the
// root-only ManagementDoc `deck-investor`, never in the public repository or the bundle.
export default function ConsoleInvestorPresentationPage() {
  return (
    <DeckPage
      slug="deck-investor"
      title="Investor presentation"
      description="Confidential. Amber values are owner inputs still to be filled in. Export to PowerPoint, Word or PDF."
      emptyHint="No investor deck saved yet. Use Edit source to load the seed file (docs/internal/decks/investor.json in the operator's checkout)."
    />
  );
}
