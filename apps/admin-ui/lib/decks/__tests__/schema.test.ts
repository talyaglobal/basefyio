import { describe, expect, it } from 'vitest';
import { collectPlaceholders, exportFileName, parseDeck, pdfSafe, textOf } from '../schema';
import { productDeck } from '../product';
import { loadInvestorSeed, sampleDeck } from './fixtures';

const investor = loadInvestorSeed();

describe('deck schema', () => {
  it('accepts the built-in product deck', () => {
    const r = parseDeck(JSON.stringify(productDeck));
    expect(r.ok).toBe(true);
    expect(productDeck.slides.length).toBe(16);
  });

  it('the product deck has no owner placeholders (it is public-safe and complete)', () => {
    expect(collectPlaceholders(productDeck)).toEqual([]);
  });

  it('every slide has a title and a unique id', () => {
    for (const deck of [productDeck, sampleDeck, ...(investor ? [investor] : [])]) {
      const ids = deck.slides.map((s) => s.id);
      expect(new Set(ids).size).toBe(ids.length);
      for (const s of deck.slides) expect(s.title.trim().length).toBeGreaterThan(0);
    }
  });

  it('keeps deck text inside the PDF font (Latin-1 after pdfSafe, no "?" substitutions)', () => {
    for (const deck of [productDeck, ...(investor ? [investor] : [])]) {
      const all = JSON.stringify(deck);
      expect(pdfSafe(all)).not.toMatch(/[^\u0000-ÿ]/);
      expect(pdfSafe(all).split('?').length).toBe(all.split('?').length);
    }
  });

  it.skipIf(!investor)('accepts the investor seed and finds its placeholders', () => {
    expect(investor!.slides.length).toBe(15);
    expect(investor!.confidential).toBe(true);
    const gaps = collectPlaceholders(investor!);
    for (const id of ['market', 'traction', 'team', 'ask']) {
      expect(gaps.some((g) => g.slideId === id)).toBe(true);
    }
  });

  it('rejects a slide without a title, a wrong kind and a missing body', () => {
    const bad = {
      ...sampleDeck,
      slides: [
        { id: 'a', kind: 'bullets', title: '   ', bullets: ['x'] },
        { id: 'b', kind: 'poster', title: 'B' },
        { id: 'c', kind: 'table', title: 'C' },
      ],
    };
    const r = parseDeck(bad);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors.join('\n')).toMatch(/slide 1 \(a\) > title: Every slide needs a title/);
      expect(r.errors.join('\n')).toMatch(/slide 2 \(b\) > kind/);
      expect(r.errors.join('\n')).toMatch(/slide 3 \(c\) > table: A "table" slide needs table/);
    }
  });

  it('rejects duplicate slide ids, ragged tables, unknown fields and bad JSON', () => {
    const dup = parseDeck({ ...sampleDeck, slides: [sampleDeck.slides[0], sampleDeck.slides[0]] });
    expect(dup.ok).toBe(false);
    const ragged = parseDeck({
      ...sampleDeck,
      slides: [{ id: 't', kind: 'table', title: 'T', table: { columns: ['a', 'b'], rows: [['1']] } }],
    });
    expect(ragged.ok).toBe(false);
    expect(parseDeck({ ...sampleDeck, extra: 1 }).ok).toBe(false);
    const json = parseDeck('{ not json');
    expect(json.ok).toBe(false);
    if (!json.ok) expect(json.errors[0]).toMatch(/Not valid JSON/);
  });

  it('detects placeholders in every position', () => {
    const where = collectPlaceholders(sampleDeck).map((g) => `${g.slideId}:${g.where}`);
    expect(where).toEqual(['list:slide', 'list:bullet 2', 'grid:table 1:3', 'nums:stat "Users"', 'cols:Right 1', 'end:subtitle']);
    expect(textOf({ placeholder: 'OWNER: x' })).toBe('[Owner input: x]');
  });

  it('names export files basefyio-<id>-<date>.<ext>', () => {
    expect(exportFileName(productDeck, 'pptx', new Date('2026-12-01T10:00:00Z'))).toBe('basefyio-product-2026-12-01.pptx');
  });
});
