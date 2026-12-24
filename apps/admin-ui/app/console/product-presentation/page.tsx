'use client';

import { useTranslations } from 'next-intl';
import { DeckPage } from '@/components/console/deck/deck-page';
import { productDeck } from '@/lib/decks/product';

export default function ConsoleProductPresentationPage() {
  const text = useTranslations('consoleDecks.product');
  return (
    <DeckPage
      slug="deck-product"
      title={text('title')}
      description={text('description')}
      builtIn={productDeck}
    />
  );
}
