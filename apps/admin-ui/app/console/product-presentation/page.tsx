'use client';

import { DeckPage } from '@/components/console/deck/deck-page';
import { productDeck } from '@/lib/decks/product';

export default function ConsoleProductPresentationPage() {
  return (
    <DeckPage
      slug="deck-product"
      title="Product presentation"
      description="What basefyio is and does, for customers and partners. Export to PowerPoint, Word or PDF."
      builtIn={productDeck}
    />
  );
}
