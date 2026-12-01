import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { deckToDocx } from '../export/docx';
import { deckToPdf } from '../export/pdf';
import { deckToPptx } from '../export/pptx';
import { productDeck } from '../product';
import { exportFileName, type Deck, type ExportFormat } from '../schema';
import { loadInvestorSeed, sampleDeck } from './fixtures';

/** Set DECK_SAMPLES_DIR to keep the generated files for opening by hand. */
const samplesDir = process.env.DECK_SAMPLES_DIR;
function keep(deck: Deck, ext: ExportFormat, bytes: ArrayBuffer) {
  if (!samplesDir) return;
  mkdirSync(samplesDir, { recursive: true });
  writeFileSync(join(samplesDir, exportFileName(deck, ext)), Buffer.from(bytes));
}

const xmlEscape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const investor = loadInvestorSeed();
const decks: Deck[] = [sampleDeck, productDeck, ...(investor ? [investor] : [])];

describe.each(decks.map((d) => [d.id, d] as const))('exports of the %s deck', (_id, deck) => {
  it('PPTX: one slide file per slide, the title on slide 1, speaker notes', async () => {
    const bytes = await deckToPptx(deck);
    keep(deck, 'pptx', bytes);
    const zip = await JSZip.loadAsync(bytes);
    const slides = Object.keys(zip.files).filter((f) => /^ppt\/slides\/slide\d+\.xml$/.test(f));
    expect(slides.length).toBe(deck.slides.length);
    const first = await zip.file('ppt/slides/slide1.xml')!.async('string');
    expect(first).toContain(xmlEscape(deck.slides[0].title));
    for (let i = 0; i < deck.slides.length; i++) {
      const xml = await zip.file(`ppt/slides/slide${i + 1}.xml`)!.async('string');
      expect(xml).toContain(xmlEscape(deck.slides[i].title));
    }
    const noted = deck.slides.findIndex((s) => s.notes);
    if (noted >= 0) {
      const notesFiles = Object.keys(zip.files).filter((f) => /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(f));
      expect(notesFiles.length).toBeGreaterThan(0);
      const notes = await zip.file(`ppt/notesSlides/notesSlide${noted + 1}.xml`)!.async('string');
      expect(notes).toContain(xmlEscape(deck.slides[noted].notes!));
    }
  });

  it('DOCX: every slide title is in the document, with speaker notes', async () => {
    const bytes = await deckToDocx(deck);
    keep(deck, 'docx', bytes);
    const zip = await JSZip.loadAsync(bytes);
    const xml = await zip.file('word/document.xml')!.async('string');
    for (const s of deck.slides) expect(xml).toContain(xmlEscape(s.title));
    if (deck.slides.some((s) => s.notes)) expect(xml).toContain('Speaker notes');
    if (deck.slides.some((s) => s.table)) expect(xml).toContain('<w:tbl>');
  });

  it('PDF: a PDF with one page per slide', async () => {
    const bytes = await deckToPdf(deck);
    keep(deck, 'pdf', bytes);
    const text = Buffer.from(bytes).toString('latin1');
    expect(text.startsWith('%PDF-')).toBe(true);
    const pages = text.match(/\/Type \/Page(?!s)/g) ?? [];
    expect(pages.length).toBe(deck.slides.length);
  });
});

describe('investor deck', () => {
  it.skipIf(!!investor)('is skipped without the seed (it never lives in the repository)', () => {
    expect(investor).toBeNull();
  });
});
