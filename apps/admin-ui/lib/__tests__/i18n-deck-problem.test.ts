import { createTranslator } from 'next-intl';
import { describe, expect, it } from 'vitest';
import consoleDecks from '../../messages/en/consoleDecks.json';
import { parseDeck } from '../decks/schema';
import { describeDeckIssue } from '../../components/console/deck/deck-problem';

const t = createTranslator({ locale: 'en', messages: { consoleDecks }, namespace: 'consoleDecks.invalid' });

const slide = { id: 'a', kind: 'bullets', title: 'A', bullets: ['x'] };
const deck = { id: 'd', title: 'D', version: '1', updatedAt: '2026-12-01', slides: [slide] };

describe('describeDeckIssue', () => {
  it('words every finding in English exactly as the deck model does', () => {
    const broken: unknown[] = [
      '{ not json',
      { ...deck, extra: 1 },
      { ...deck, extra: 1, more: 2 },
      { ...deck, id: 'D D', updatedAt: 'today', title: '' },
      { ...deck, title: 5, slides: [] },
      { ...deck, slides: [slide, slide] },
      { ...deck, slides: [{ id: 'B B', kind: 'poster', title: '  ' }] },
      { ...deck, slides: [{ id: 'c', kind: 'table', title: 'C' }] },
      { ...deck, slides: [{ id: 't', kind: 'table', title: 'T', table: { columns: ['a', 'b'], rows: [['1']] } }] },
      { ...deck, slides: [{ id: 's', kind: 'stats', title: 'S', stats: Array(7).fill({ label: 'l', value: 'v' }) }] },
      { ...deck, slides: [{ ...slide, bullets: [3], columns: [] }] },
      null,
    ];
    for (const source of broken) {
      const result = parseDeck(source);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.issues.map((i) => describeDeckIssue(t, i))).toEqual(result.errors);
    }
  });
});
