// i18n-lint-disable-file -- presentations stay English: slide content, exported files and the deck model's messages
import PptxGenJS from 'pptxgenjs';
import { isPlaceholder, ownerText, textOf, type Deck, type Slide, type Text } from '../schema';
import { deckTheme as T, listFontSize } from '../theme';
import { bodyBottom, bodyWidth, G } from './layout';

/** Stage pixels to inches (the 16:9 layout is 10 x 5.625 in). */
const inch = (px: number) => px / 96;
/** Stage pixels to points. */
const pt = (px: number) => Math.round(px * 0.75 * 10) / 10;

type Run = PptxGenJS.TextProps;
type SlideApi = PptxGenJS.Slide;

/** One text value as runs: placeholders get an amber "Owner input" tag. */
function runsFor(v: Text, base: PptxGenJS.TextPropsOptions = {}): Run[] {
  if (!isPlaceholder(v)) return [{ text: v, options: { ...base } }];
  return [
    { text: 'Owner input: ', options: { ...base, bold: true, color: T.amber, highlight: T.amberSoft } },
    { text: ownerText(v.placeholder), options: { ...base, color: T.amber, highlight: T.amberSoft } },
  ];
}

/** A list of values as bullet paragraphs. */
function bulletRuns(items: Text[], fontSizePx: number): Run[] {
  const out: Run[] = [];
  items.forEach((item) => {
    const runs = runsFor(item, { fontSize: pt(fontSizePx), color: T.foreground });
    runs[0].options = { ...runs[0].options, bullet: { indent: 14 }, paraSpaceAfter: 6 };
    runs[runs.length - 1].options = { ...runs[runs.length - 1].options, breakLine: true };
    out.push(...runs);
  });
  return out;
}

function addChrome(pptx: PptxGenJS, s: SlideApi, deck: Deck, slide: Slide, index: number, total: number) {
  s.background = { color: T.surface };
  s.addShape(pptx.ShapeType.rect, {
    x: 0,
    y: 0,
    w: inch(G.w),
    h: inch(G.accentH),
    fill: { color: T.primary },
    line: { color: T.primary, width: 0 },
  });
  const footY = inch(G.footerY);
  s.addText(`${deck.title}${deck.subtitle ? ` · ${deck.subtitle}` : ''}`, {
    x: inch(G.padX),
    y: footY,
    w: inch(400),
    h: inch(22),
    fontFace: T.font,
    fontSize: 9,
    color: T.muted,
    margin: 0,
  });
  if (deck.confidential) {
    s.addText('Confidential', {
      x: inch(G.w / 2 - 80),
      y: footY,
      w: inch(160),
      h: inch(22),
      align: 'center',
      fontFace: T.font,
      fontSize: 9,
      bold: true,
      color: T.amber,
      margin: 0,
    });
  }
  s.addText(`${index + 1} / ${total}`, {
    x: inch(G.w - G.padX - 120),
    y: footY,
    w: inch(120),
    h: inch(22),
    align: 'right',
    fontFace: T.font,
    fontSize: 9,
    color: T.muted,
    margin: 0,
  });
  if (slide.placeholder) {
    const y = G.footerY - G.bannerH - 8;
    s.addShape(pptx.ShapeType.rect, {
      x: inch(G.padX),
      y: inch(y),
      w: inch(bodyWidth),
      h: inch(G.bannerH),
      fill: { color: T.amberSoft },
      line: { color: T.amber, width: 0.75 },
    });
    s.addText(
      [
        { text: 'Owner input: ', options: { bold: true } },
        { text: ownerText(slide.placeholder) },
      ],
      {
        x: inch(G.padX + 10),
        y: inch(y),
        w: inch(bodyWidth - 20),
        h: inch(G.bannerH),
        valign: 'middle',
        fontFace: T.font,
        fontSize: 10,
        color: T.amber,
        margin: 0,
      },
    );
  }
}

function addHeading(s: SlideApi, slide: Slide) {
  if (slide.kicker) {
    s.addText(slide.kicker.toUpperCase(), {
      x: inch(G.padX),
      y: inch(G.kickerY),
      w: inch(bodyWidth),
      h: inch(20),
      fontFace: T.font,
      fontSize: 10,
      bold: true,
      charSpacing: 1,
      color: T.primary,
      margin: 0,
    });
  }
  s.addText(slide.title, {
    x: inch(G.padX),
    y: inch(G.titleY),
    w: inch(bodyWidth),
    h: inch(G.titleH),
    valign: 'top',
    fontFace: T.font,
    fontSize: 26,
    bold: true,
    color: T.foreground,
    margin: 0,
    fit: 'shrink',
  });
}

function addCover(s: SlideApi, slide: Slide) {
  const closing = slide.kind === 'closing';
  if (slide.kicker) {
    s.addText(slide.kicker.toUpperCase(), {
      x: inch(G.padX),
      y: inch(150),
      w: inch(bodyWidth),
      h: inch(22),
      fontFace: T.font,
      fontSize: 12,
      bold: true,
      charSpacing: 1,
      color: T.primary,
      margin: 0,
    });
  }
  s.addText(slide.title, {
    x: inch(G.padX),
    y: inch(178),
    w: inch(bodyWidth),
    h: inch(80),
    fontFace: T.font,
    fontSize: closing ? 36 : 44,
    bold: true,
    color: T.foreground,
    margin: 0,
    fit: 'shrink',
  });
  if (slide.subtitle) {
    s.addText(runsFor(slide.subtitle), {
      x: inch(G.padX),
      y: inch(262),
      w: inch(bodyWidth),
      h: inch(40),
      fontFace: T.font,
      fontSize: 18,
      color: closing ? T.primary : T.muted,
      bold: closing,
      margin: 0,
    });
  }
  if (slide.bullets?.length) {
    s.addText(bulletRuns(slide.bullets, 17), {
      x: inch(G.padX),
      y: inch(318),
      w: inch(bodyWidth),
      h: inch(bodyBottom(slide) - 318),
      valign: 'top',
      fontFace: T.font,
      margin: 0,
      fit: 'shrink',
    });
  }
}

function addBullets(s: SlideApi, slide: Slide, items: Text[]) {
  s.addText(bulletRuns(items, listFontSize(items.length)), {
    x: inch(G.padX),
    y: inch(G.bodyY),
    w: inch(bodyWidth),
    h: inch(bodyBottom(slide) - G.bodyY),
    valign: 'top',
    fontFace: T.font,
    margin: 0,
    fit: 'shrink',
  });
}

function cellText(v: Text): string {
  return isPlaceholder(v) ? textOf(v) : v;
}

function addTable(s: SlideApi, slide: Slide) {
  const t = slide.table!;
  const fontSize = t.rows.length > 7 || t.columns.length > 4 ? 10 : 12;
  const header: PptxGenJS.TableCell[] = t.columns.map((c) => ({
    text: c,
    options: { bold: true, color: T.foreground, fill: { color: T.primarySoft } },
  }));
  const rows: PptxGenJS.TableRow[] = [
    header,
    ...t.rows.map((r) =>
      r.map((c, ci) => ({
        text: cellText(c),
        options: {
          color: isPlaceholder(c) ? T.amber : T.foreground,
          fill: isPlaceholder(c) ? { color: T.amberSoft } : undefined,
          bold: ci === 0 && t.columns[0] === '' ? true : undefined,
        },
      })),
    ),
  ];
  const tableH = bodyBottom(slide) - G.bodyY - (t.caption ? 26 : 0);
  s.addTable(rows, {
    x: inch(G.padX),
    y: inch(G.bodyY),
    w: inch(bodyWidth),
    fontFace: T.font,
    fontSize,
    border: { type: 'solid', pt: 0.5, color: T.border },
    margin: 0.06,
    autoPage: false,
    rowH: Math.min(inch(tableH / (t.rows.length + 1)), 0.42),
  });
  if (t.caption) {
    s.addText(t.caption, {
      x: inch(G.padX),
      y: inch(bodyBottom(slide) - 22),
      w: inch(bodyWidth),
      h: inch(20),
      fontFace: T.font,
      fontSize: 9,
      italic: true,
      color: T.muted,
      margin: 0,
    });
  }
}

function addStats(pptx: PptxGenJS, s: SlideApi, slide: Slide) {
  const stats = slide.stats!;
  const perRow = stats.length <= 3 ? stats.length : Math.ceil(stats.length / 2);
  const rowsN = Math.ceil(stats.length / perRow);
  const gap = 16;
  const boxW = (bodyWidth - gap * (perRow - 1)) / perRow;
  const avail = bodyBottom(slide) - G.bodyY;
  const boxH = Math.min(150, (avail - gap * (rowsN - 1)) / rowsN);
  stats.forEach((st, i) => {
    const x = G.padX + (i % perRow) * (boxW + gap);
    const y = G.bodyY + Math.floor(i / perRow) * (boxH + gap);
    const ph = isPlaceholder(st.value);
    s.addShape(pptx.ShapeType.rect, {
      x: inch(x),
      y: inch(y),
      w: inch(boxW),
      h: inch(boxH),
      fill: { color: ph ? T.amberSoft : T.background },
      line: { color: ph ? T.amber : T.border, width: 0.75 },
    });
    s.addText(st.label.toUpperCase(), {
      x: inch(x + 14),
      y: inch(y + 12),
      w: inch(boxW - 28),
      h: inch(18),
      fontFace: T.font,
      fontSize: 9,
      bold: true,
      color: T.muted,
      margin: 0,
    });
    s.addText(ph ? runsFor(st.value, { fontSize: 11 }) : textOf(st.value), {
      x: inch(x + 14),
      y: inch(y + 34),
      w: inch(boxW - 28),
      h: inch(boxH - 34 - (st.hint ? 28 : 10)),
      valign: 'top',
      fontFace: T.font,
      fontSize: ph ? 11 : 26,
      bold: !ph,
      color: ph ? T.amber : T.primary,
      margin: 0,
      fit: 'shrink',
    });
    if (st.hint) {
      s.addText(st.hint, {
        x: inch(x + 14),
        y: inch(y + boxH - 26),
        w: inch(boxW - 28),
        h: inch(20),
        fontFace: T.font,
        fontSize: 9,
        color: T.muted,
        margin: 0,
      });
    }
  });
}

function addColumns(pptx: PptxGenJS, s: SlideApi, slide: Slide) {
  const gap = 24;
  const colW = (bodyWidth - gap) / 2;
  const h = bodyBottom(slide) - G.bodyY;
  slide.columns!.forEach((col, i) => {
    const x = G.padX + i * (colW + gap);
    s.addShape(pptx.ShapeType.rect, {
      x: inch(x),
      y: inch(G.bodyY),
      w: inch(colW),
      h: inch(h),
      fill: { color: T.background },
      line: { color: T.border, width: 0.75 },
    });
    s.addText(col.title, {
      x: inch(x + 16),
      y: inch(G.bodyY + 12),
      w: inch(colW - 32),
      h: inch(26),
      fontFace: T.font,
      fontSize: 14,
      bold: true,
      color: T.primary,
      margin: 0,
    });
    s.addText(bulletRuns(col.bullets, Math.min(17, listFontSize(col.bullets.length + 1))), {
      x: inch(x + 16),
      y: inch(G.bodyY + 46),
      w: inch(colW - 32),
      h: inch(h - 58),
      valign: 'top',
      fontFace: T.font,
      margin: 0,
      fit: 'shrink',
    });
  });
}

function buildPresentation(deck: Deck): PptxGenJS {
  const pptx = new PptxGenJS();
  pptx.layout = 'LAYOUT_16x9';
  pptx.author = 'basefyio';
  pptx.company = 'basefyio';
  pptx.title = deck.subtitle ? `${deck.title} - ${deck.subtitle}` : deck.title;
  pptx.subject = `Version ${deck.version}, facts checked ${deck.updatedAt}`;

  deck.slides.forEach((slide, i) => {
    const s = pptx.addSlide();
    addChrome(pptx, s, deck, slide, i, deck.slides.length);
    if (slide.kind === 'title' || slide.kind === 'closing') {
      addCover(s, slide);
    } else {
      addHeading(s, slide);
      if (slide.subtitle && slide.kind !== 'table') {
        // Subtitles on content slides sit under the title as a lead line.
        s.addText(runsFor(slide.subtitle), {
          x: inch(G.padX),
          y: inch(G.bodyY - 16),
          w: inch(bodyWidth),
          h: inch(18),
          fontFace: T.font,
          fontSize: 12,
          color: T.muted,
          margin: 0,
        });
      }
      if (slide.kind === 'bullets') addBullets(s, slide, slide.bullets ?? []);
      if (slide.kind === 'table') addTable(s, slide);
      if (slide.kind === 'stats') addStats(pptx, s, slide);
      if (slide.kind === 'two-column') addColumns(pptx, s, slide);
    }
    if (slide.notes) s.addNotes(slide.notes);
  });
  return pptx;
}

/** Render a deck to a .pptx file. Pure: the same deck gives the same slides in Node and the browser. */
export async function deckToPptx(deck: Deck): Promise<ArrayBuffer> {
  const out = await buildPresentation(deck).write({ outputType: 'arraybuffer' });
  return out as ArrayBuffer;
}
