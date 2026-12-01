import { jsPDF } from 'jspdf';
import { isPlaceholder, ownerText, pdfSafe, textOf, type Deck, type Slide, type Text } from '../schema';
import { deckTheme as T, hex, listFontSize } from '../theme';
import { bodyBottom, bodyWidth, G } from './layout';

/**
 * Vector PDF, one landscape 16:9 page per slide (960 x 540 pt, the stage size 1:1), drawn from
 * the deck model with the standard Helvetica font. No speaker notes, so pages = slides.
 */

const LINE = 1.25;
const FONT = T.pdfFont;

function setText(doc: jsPDF, size: number, color: string, style: 'normal' | 'bold' | 'italic' = 'normal') {
  doc.setFont(FONT, style);
  doc.setFontSize(size);
  doc.setTextColor(hex(color));
}

const plain = (v: Text) => pdfSafe(isPlaceholder(v) ? `Owner input: ${ownerText(v.placeholder)}` : v);

/** Lines of a value at a width; placeholders are drawn amber on a soft amber band. */
function drawValue(doc: jsPDF, v: Text, x: number, y: number, w: number, size: number, color: string, style: 'normal' | 'bold' = 'normal'): number {
  const ph = isPlaceholder(v);
  setText(doc, size, ph ? T.amber : color, ph ? 'normal' : style);
  const lines = doc.splitTextToSize(plain(v), w) as string[];
  const h = lines.length * size * LINE;
  if (ph) {
    doc.setFillColor(hex(T.amberSoft));
    doc.rect(x - 3, y - 2, w + 6, h + 2, 'F');
    setText(doc, size, T.amber, 'normal');
  }
  doc.text(lines, x, y, { baseline: 'top', lineHeightFactor: LINE });
  return h;
}

/** Height a list takes at a font size. */
function listHeight(doc: jsPDF, items: Text[], w: number, size: number): number {
  doc.setFont(FONT, 'normal');
  doc.setFontSize(size);
  return items.reduce((sum, it) => sum + (doc.splitTextToSize(plain(it), w - 20) as string[]).length * size * LINE + size * 0.45, 0);
}

function drawList(doc: jsPDF, items: Text[], x: number, y: number, w: number, maxH: number, startSize: number) {
  let size = startSize;
  while (size > 10 && listHeight(doc, items, w, size) > maxH) size -= 1;
  let cy = y;
  for (const it of items) {
    doc.setFillColor(hex(isPlaceholder(it) ? T.amber : T.primary));
    doc.circle(x + 4, cy + size * 0.55, Math.max(2, size * 0.14), 'F');
    cy += drawValue(doc, it, x + 20, cy, w - 20, size, T.foreground) + size * 0.45;
  }
}

function drawChrome(doc: jsPDF, deck: Deck, slide: Slide, index: number, total: number) {
  doc.setFillColor(hex(T.surface));
  doc.rect(0, 0, G.w, G.h, 'F');
  doc.setFillColor(hex(T.primary));
  doc.rect(0, 0, G.w, G.accentH, 'F');
  setText(doc, 9, T.muted);
  doc.text(pdfSafe(`${deck.title}${deck.subtitle ? ` - ${deck.subtitle}` : ''}`), G.padX, G.footerY, { baseline: 'top' });
  doc.text(`${index + 1} / ${total}`, G.w - G.padX, G.footerY, { baseline: 'top', align: 'right' });
  if (deck.confidential) {
    setText(doc, 9, T.amber, 'bold');
    doc.text('Confidential', G.w / 2, G.footerY, { baseline: 'top', align: 'center' });
  }
  if (slide.placeholder) {
    const y = G.footerY - G.bannerH - 8;
    doc.setFillColor(hex(T.amberSoft));
    doc.setDrawColor(hex(T.amber));
    doc.setLineWidth(0.75);
    doc.rect(G.padX, y, bodyWidth, G.bannerH, 'FD');
    setText(doc, 10, T.amber, 'bold');
    const line = (doc.splitTextToSize(pdfSafe(`Owner input: ${ownerText(slide.placeholder)}`), bodyWidth - 20) as string[])[0];
    doc.text(line, G.padX + 10, y + G.bannerH / 2, { baseline: 'middle' });
  }
}

function drawHeading(doc: jsPDF, slide: Slide) {
  if (slide.kicker) {
    setText(doc, 10, T.primary, 'bold');
    doc.text(pdfSafe(slide.kicker.toUpperCase()), G.padX, G.kickerY, { baseline: 'top' });
  }
  let size = 26;
  setText(doc, size, T.foreground, 'bold');
  let lines = doc.splitTextToSize(pdfSafe(slide.title), bodyWidth) as string[];
  while (lines.length > 2 && size > 18) {
    size -= 2;
    doc.setFontSize(size);
    lines = doc.splitTextToSize(pdfSafe(slide.title), bodyWidth) as string[];
  }
  doc.text(lines.slice(0, 2), G.padX, G.titleY, { baseline: 'top', lineHeightFactor: 1.15 });
}

function drawCover(doc: jsPDF, slide: Slide) {
  const closing = slide.kind === 'closing';
  if (slide.kicker) {
    setText(doc, 12, T.primary, 'bold');
    doc.text(pdfSafe(slide.kicker.toUpperCase()), G.padX, 150, { baseline: 'top' });
  }
  setText(doc, closing ? 36 : 44, T.foreground, 'bold');
  const title = doc.splitTextToSize(pdfSafe(slide.title), bodyWidth) as string[];
  doc.text(title.slice(0, 2), G.padX, 178, { baseline: 'top', lineHeightFactor: 1.1 });
  let y = 178 + Math.min(2, title.length) * (closing ? 36 : 44) * 1.1 + 10;
  if (slide.subtitle) {
    y += drawValue(doc, slide.subtitle, G.padX, y, bodyWidth, 18, closing ? T.primary : T.muted, closing ? 'bold' : 'normal') + 18;
  }
  if (slide.bullets?.length) drawList(doc, slide.bullets, G.padX, Math.max(y, 300), bodyWidth, bodyBottom(slide) - Math.max(y, 300), 17);
}

function drawTable(doc: jsPDF, slide: Slide) {
  const t = slide.table!;
  const maxH = bodyBottom(slide) - G.bodyY - (t.caption ? 24 : 0);
  const n = t.columns.length;
  // The first column holds labels: a little wider when it is a row header.
  const firstW = t.columns[0] === '' ? bodyWidth * 0.26 : bodyWidth / n;
  const restW = (bodyWidth - firstW) / Math.max(1, n - 1);
  const widths = t.columns.map((_, i) => (i === 0 ? firstW : restW));
  const pad = 6;

  const measure = (size: number) => {
    doc.setFontSize(size);
    const rowHeights = [t.columns as Text[], ...t.rows].map((row) =>
      Math.max(...row.map((c, ci) => (doc.splitTextToSize(plain(c), widths[ci] - 2 * pad) as string[]).length)) * size * LINE + 2 * pad,
    );
    return rowHeights;
  };
  let size = 13;
  let heights = measure(size);
  while (size > 8 && heights.reduce((a, b) => a + b, 0) > maxH) {
    size -= 1;
    heights = measure(size);
  }

  let y = G.bodyY;
  [t.columns as Text[], ...t.rows].forEach((row, ri) => {
    let x = G.padX;
    row.forEach((c, ci) => {
      const ph = isPlaceholder(c);
      doc.setDrawColor(hex(T.border));
      doc.setLineWidth(0.5);
      doc.setFillColor(hex(ri === 0 ? T.primarySoft : ph ? T.amberSoft : T.surface));
      doc.rect(x, y, widths[ci], heights[ri], 'FD');
      setText(doc, size, ph ? T.amber : T.foreground, ri === 0 || (ci === 0 && t.columns[0] === '') ? 'bold' : 'normal');
      doc.text(doc.splitTextToSize(plain(c), widths[ci] - 2 * pad) as string[], x + pad, y + pad, {
        baseline: 'top',
        lineHeightFactor: LINE,
      });
      x += widths[ci];
    });
    y += heights[ri];
  });
  if (t.caption) {
    setText(doc, 9, T.muted, 'italic');
    doc.text(doc.splitTextToSize(pdfSafe(t.caption), bodyWidth) as string[], G.padX, Math.min(y + 8, bodyBottom(slide) - 18), {
      baseline: 'top',
    });
  }
}

function drawStats(doc: jsPDF, slide: Slide) {
  const stats = slide.stats!;
  const perRow = stats.length <= 3 ? stats.length : Math.ceil(stats.length / 2);
  const rowsN = Math.ceil(stats.length / perRow);
  const gap = 16;
  const boxW = (bodyWidth - gap * (perRow - 1)) / perRow;
  const boxH = Math.min(150, (bodyBottom(slide) - G.bodyY - gap * (rowsN - 1)) / rowsN);
  stats.forEach((st, i) => {
    const x = G.padX + (i % perRow) * (boxW + gap);
    const y = G.bodyY + Math.floor(i / perRow) * (boxH + gap);
    const ph = isPlaceholder(st.value);
    doc.setFillColor(hex(ph ? T.amberSoft : T.background));
    doc.setDrawColor(hex(ph ? T.amber : T.border));
    doc.setLineWidth(0.75);
    doc.rect(x, y, boxW, boxH, 'FD');
    setText(doc, 9, T.muted, 'bold');
    doc.text(pdfSafe(st.label.toUpperCase()), x + 14, y + 12, { baseline: 'top' });
    if (ph) {
      setText(doc, 11, T.amber);
      doc.text((doc.splitTextToSize(plain(st.value), boxW - 28) as string[]).slice(0, 4), x + 14, y + 34, { baseline: 'top', lineHeightFactor: LINE });
    } else {
      setText(doc, 26, T.primary, 'bold');
      doc.text((doc.splitTextToSize(pdfSafe(textOf(st.value)), boxW - 28) as string[]).slice(0, 2), x + 14, y + 34, { baseline: 'top' });
    }
    if (st.hint) {
      setText(doc, 9, T.muted);
      doc.text((doc.splitTextToSize(pdfSafe(st.hint), boxW - 28) as string[]).slice(0, 2), x + 14, y + boxH - 26, { baseline: 'top' });
    }
  });
}

function drawColumns(doc: jsPDF, slide: Slide) {
  const gap = 24;
  const colW = (bodyWidth - gap) / 2;
  const h = bodyBottom(slide) - G.bodyY;
  slide.columns!.forEach((col, i) => {
    const x = G.padX + i * (colW + gap);
    doc.setFillColor(hex(T.background));
    doc.setDrawColor(hex(T.border));
    doc.setLineWidth(0.75);
    doc.rect(x, G.bodyY, colW, h, 'FD');
    setText(doc, 14, T.primary, 'bold');
    doc.text(pdfSafe(col.title), x + 16, G.bodyY + 14, { baseline: 'top' });
    drawList(doc, col.bullets, x + 16, G.bodyY + 46, colW - 32, h - 58, Math.min(17, listFontSize(col.bullets.length + 1)));
  });
}

function buildPdf(deck: Deck): jsPDF {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: [G.w, G.h], compress: true });
  doc.setProperties({
    title: pdfSafe(deck.subtitle ? `${deck.title} - ${deck.subtitle}` : deck.title),
    subject: `Version ${deck.version}, facts checked ${deck.updatedAt}`,
    author: 'basefyio',
    creator: 'basefyio console',
  });
  deck.slides.forEach((slide, i) => {
    if (i > 0) doc.addPage([G.w, G.h], 'landscape');
    drawChrome(doc, deck, slide, i, deck.slides.length);
    if (slide.kind === 'title' || slide.kind === 'closing') {
      drawCover(doc, slide);
      return;
    }
    drawHeading(doc, slide);
    const maxH = bodyBottom(slide) - G.bodyY;
    if (slide.kind === 'bullets') {
      drawList(doc, slide.bullets ?? [], G.padX, G.bodyY, bodyWidth, maxH, listFontSize((slide.bullets ?? []).length));
    }
    if (slide.kind === 'table') drawTable(doc, slide);
    if (slide.kind === 'stats') drawStats(doc, slide);
    if (slide.kind === 'two-column') drawColumns(doc, slide);
  });
  return doc;
}

/** Render a deck to a PDF file. */
export async function deckToPdf(deck: Deck): Promise<ArrayBuffer> {
  return buildPdf(deck).output('arraybuffer');
}
