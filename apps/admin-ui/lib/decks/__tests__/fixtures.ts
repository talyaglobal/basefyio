import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseDeck, type Deck } from '../schema';

/**
 * The investor deck is never in the repository. Its seed lives in the operator's checkout at
 * docs/internal/decks/investor.json (gitignored); point INVESTOR_DECK_SEED at it to test it.
 * Without it the investor tests are skipped.
 */
export const investorSeedPath =
  process.env.INVESTOR_DECK_SEED ||
  fileURLToPath(new URL('../../../../../docs/internal/decks/investor.json', import.meta.url));

export function loadInvestorSeed(): Deck | null {
  if (!existsSync(investorSeedPath)) return null;
  const parsed = parseDeck(readFileSync(investorSeedPath, 'utf8'));
  if (!parsed.ok) throw new Error(`Investor seed does not parse:\n${parsed.errors.join('\n')}`);
  return parsed.deck;
}

/** A small deck with every slide kind and placeholders in every position. */
export const sampleDeck: Deck = {
  id: 'sample',
  title: 'Sample deck',
  subtitle: 'Every slide kind',
  version: '1',
  updatedAt: '2026-12-01',
  confidential: true,
  slides: [
    { id: 'cover', kind: 'title', title: 'Cover title', kicker: 'Kicker', subtitle: 'Subtitle', notes: 'Cover notes & <markup>' },
    { id: 'list', kind: 'bullets', title: 'List slide', bullets: ['One', { placeholder: 'OWNER: two' }], placeholder: 'OWNER: banner' },
    {
      id: 'grid',
      kind: 'table',
      title: 'Table slide',
      table: { columns: ['', 'A', 'B'], rows: [['Row', '1', { placeholder: 'OWNER: cell' }]], caption: 'Caption' },
    },
    { id: 'nums', kind: 'stats', title: 'Stats slide', stats: [{ label: 'Users', value: { placeholder: 'OWNER: users' } }, { label: 'DBs', value: '~250', hint: 'hint' }] },
    {
      id: 'cols',
      kind: 'two-column',
      title: 'Columns slide',
      columns: [
        { title: 'Left', bullets: ['L1'] },
        { title: 'Right', bullets: [{ placeholder: 'OWNER: r1' }] },
      ],
    },
    { id: 'end', kind: 'closing', title: 'Closing slide', subtitle: { placeholder: 'OWNER: ask' }, bullets: ['Contact'] },
  ],
};
