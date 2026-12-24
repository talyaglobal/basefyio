// i18n-lint-disable-file -- presentations stay English: slide content, exported files and the deck model's messages
import {
  AlignmentType,
  BorderStyle,
  Document,
  Footer,
  HeadingLevel,
  Packer,
  PageNumber,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx';
import { isPlaceholder, ownerText, type Deck, type Slide, type Text } from '../schema';
import { deckTheme as T } from '../theme';

/** One value as runs; a placeholder gets a bold amber "Owner input" tag on a yellow highlight. */
function runs(v: Text, opts: { bold?: boolean; size?: number; color?: string } = {}): TextRun[] {
  if (!isPlaceholder(v)) return [new TextRun({ text: v, ...opts })];
  return [
    new TextRun({ text: 'Owner input: ', bold: true, color: T.amber, highlight: 'yellow', size: opts.size }),
    new TextRun({ text: ownerText(v.placeholder), color: T.amber, highlight: 'yellow', size: opts.size }),
  ];
}

const bullet = (v: Text) => new Paragraph({ bullet: { level: 0 }, spacing: { after: 60 }, children: runs(v) });

const cellBorder = { style: BorderStyle.SINGLE, size: 4, color: T.border };
const borders = { top: cellBorder, bottom: cellBorder, left: cellBorder, right: cellBorder };

function cell(children: Paragraph[], header = false, amber = false): TableCell {
  return new TableCell({
    children,
    borders,
    margins: { top: 60, bottom: 60, left: 100, right: 100 },
    shading: header
      ? { type: ShadingType.CLEAR, color: 'auto', fill: T.primarySoft }
      : amber
        ? { type: ShadingType.CLEAR, color: 'auto', fill: T.amberSoft }
        : undefined,
  });
}

function table(header: string[], rows: Text[][]): Table {
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: [
      new TableRow({
        tableHeader: true,
        children: header.map((h) => cell([new Paragraph({ children: [new TextRun({ text: h, bold: true })] })], true)),
      }),
      ...rows.map(
        (r) =>
          new TableRow({
            children: r.map((c) => cell([new Paragraph({ children: runs(c) })], false, isPlaceholder(c))),
          }),
      ),
    ],
  });
}

function slideBlocks(slide: Slide, index: number): Array<Paragraph | Table> {
  const out: Array<Paragraph | Table> = [];
  if (slide.kicker) {
    out.push(
      new Paragraph({
        pageBreakBefore: index > 0,
        spacing: { after: 40 },
        children: [new TextRun({ text: slide.kicker.toUpperCase(), bold: true, color: T.primary, size: 18 })],
      }),
    );
  }
  out.push(
    new Paragraph({
      heading: HeadingLevel.HEADING_1,
      pageBreakBefore: index > 0 && !slide.kicker,
      children: [new TextRun({ text: slide.title })],
    }),
  );
  if (slide.placeholder) {
    out.push(new Paragraph({ spacing: { after: 120 }, children: runs({ placeholder: slide.placeholder }) }));
  }
  if (slide.subtitle) {
    out.push(new Paragraph({ spacing: { after: 120 }, children: runs(slide.subtitle, { size: 26, color: T.muted }) }));
  }
  slide.bullets?.forEach((b) => out.push(bullet(b)));
  if (slide.table) {
    out.push(table(slide.table.columns, slide.table.rows));
    if (slide.table.caption) {
      out.push(
        new Paragraph({
          spacing: { before: 80 },
          children: [new TextRun({ text: slide.table.caption, italics: true, color: T.muted, size: 18 })],
        }),
      );
    }
  }
  if (slide.stats) {
    out.push(
      table(
        ['Figure', 'Value', 'Note'],
        slide.stats.map((s) => [s.label, s.value, s.hint ?? '']),
      ),
    );
  }
  slide.columns?.forEach((col) => {
    out.push(new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun({ text: col.title })] }));
    col.bullets.forEach((b) => out.push(bullet(b)));
  });
  if (slide.notes) {
    out.push(
      new Paragraph({
        spacing: { before: 240 },
        children: [new TextRun({ text: 'Speaker notes', bold: true, color: T.muted, size: 18 })],
      }),
      new Paragraph({ children: [new TextRun({ text: slide.notes, italics: true, color: T.muted, size: 20 })] }),
    );
  }
  return out;
}

function buildDocument(deck: Deck): Document {
  const footerText = `${deck.title}${deck.subtitle ? ` · ${deck.subtitle}` : ''}${deck.confidential ? ' · Confidential' : ''}`;
  return new Document({
    creator: 'basefyio',
    title: deck.subtitle ? `${deck.title} - ${deck.subtitle}` : deck.title,
    description: `Version ${deck.version}, facts checked ${deck.updatedAt}`,
    styles: {
      default: {
        document: { run: { font: T.font, size: 22, color: T.foreground } },
        heading1: { run: { font: T.font, size: 36, bold: true, color: T.foreground }, paragraph: { spacing: { after: 160 } } },
        heading2: {
          run: { font: T.font, size: 26, bold: true, color: T.primary },
          paragraph: { spacing: { before: 200, after: 80 } },
        },
      },
    },
    sections: [
      {
        properties: {},
        footers: {
          default: new Footer({
            children: [
              new Paragraph({
                alignment: AlignmentType.RIGHT,
                children: [
                  new TextRun({ text: `${footerText} · page `, size: 16, color: T.muted }),
                  new TextRun({ children: [PageNumber.CURRENT], size: 16, color: T.muted }),
                ],
              }),
            ],
          }),
        },
        children: [
          new Paragraph({
            spacing: { after: 240 },
            children: [
              new TextRun({
                text: `Version ${deck.version} · facts checked ${deck.updatedAt}${deck.confidential ? ' · Confidential' : ''}`,
                color: T.muted,
                size: 18,
              }),
            ],
          }),
          ...deck.slides.flatMap((s, i) => slideBlocks(s, i)),
        ],
      },
    ],
  });
}

/** Render a deck to a .docx file: one heading per slide, bullets, real tables and speaker notes. */
export async function deckToDocx(deck: Deck): Promise<ArrayBuffer> {
  return Packer.toArrayBuffer(buildDocument(deck));
}
