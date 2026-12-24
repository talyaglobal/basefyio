// i18n-lint-disable-file -- presentations stay English: slide content, exported files and the deck model's messages
import { z } from '@/lib/zod';

/**
 * One typed model for a presentation deck. The viewer and the three exporters (PPTX, DOCX,
 * PDF) all render from this model, never from the DOM, so every format shows the same content.
 *
 * A text value is either a string or `{ placeholder: 'OWNER: ...' }`: a fact only the owner can
 * supply. Placeholders render amber with an "Owner input" tag in every format, so a deck with
 * gaps can be reviewed without anyone mistaking a gap for a number.
 */

export const PlaceholderSchema = z.object({ placeholder: z.string().min(1) }).strict();
export const TextSchema = z.union([z.string(), PlaceholderSchema]);

export const SLIDE_KINDS = ['title', 'bullets', 'table', 'stats', 'two-column', 'closing'] as const;

const TableSchema = z
  .object({
    /** Header cells; an empty first header marks a row-label column. */
    columns: z.array(z.string()).min(1),
    rows: z.array(z.array(TextSchema)).min(1),
    caption: z.string().optional(),
  })
  .strict();

const StatSchema = z
  .object({
    label: z.string().min(1),
    value: TextSchema,
    hint: z.string().optional(),
  })
  .strict();

const ColumnSchema = z
  .object({
    title: z.string().min(1),
    bullets: z.array(TextSchema).min(1),
  })
  .strict();

export const SlideSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/, 'Use lowercase letters, digits and dashes'),
    kind: z.enum(SLIDE_KINDS),
    title: z.string().trim().min(1, 'Every slide needs a title'),
    kicker: z.string().optional(),
    subtitle: TextSchema.optional(),
    bullets: z.array(TextSchema).optional(),
    table: TableSchema.optional(),
    stats: z.array(StatSchema).min(1).max(6).optional(),
    columns: z.array(ColumnSchema).length(2).optional(),
    /** Speaker notes: PPTX notes, a "Speaker notes" paragraph in Word, toggled in the viewer. */
    notes: z.string().optional(),
    /** A note to the owner about the whole slide, shown as an amber banner. */
    placeholder: z.string().optional(),
  })
  .strict()
  .superRefine((slide, ctx) => {
    const need = (field: 'bullets' | 'table' | 'stats' | 'columns') => {
      const v = slide[field];
      if (v === undefined || (Array.isArray(v) && v.length === 0)) {
        ctx.addIssue({ code: 'custom', path: [field], message: `A "${slide.kind}" slide needs ${field}` });
      }
    };
    if (slide.kind === 'bullets') need('bullets');
    if (slide.kind === 'table') {
      need('table');
      const cols = slide.table?.columns.length ?? 0;
      slide.table?.rows.forEach((row, i) => {
        if (row.length !== cols) {
          ctx.addIssue({
            code: 'custom',
            path: ['table', 'rows', i],
            message: `Row has ${row.length} cells, the table has ${cols} columns`,
          });
        }
      });
    }
    if (slide.kind === 'stats') need('stats');
    if (slide.kind === 'two-column') need('columns');
  });

export const DeckSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
    title: z.string().min(1),
    subtitle: z.string().optional(),
    version: z.string().min(1),
    /** yyyy-mm-dd: when the facts in the deck were last checked. */
    updatedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use yyyy-mm-dd'),
    /** Marks every page "Confidential" in the viewer and the exports. */
    confidential: z.boolean().optional(),
    slides: z.array(SlideSchema).min(1),
  })
  .strict()
  .superRefine((deck, ctx) => {
    const seen = new Set<string>();
    deck.slides.forEach((s, i) => {
      if (seen.has(s.id)) {
        ctx.addIssue({ code: 'custom', path: ['slides', i, 'id'], message: `Duplicate slide id "${s.id}"` });
      }
      seen.add(s.id);
    });
  });

export type Placeholder = z.infer<typeof PlaceholderSchema>;
export type Text = z.infer<typeof TextSchema>;
export type SlideKind = (typeof SLIDE_KINDS)[number];
export type Slide = z.infer<typeof SlideSchema>;
export type Deck = z.infer<typeof DeckSchema>;

export function isPlaceholder(v: Text | undefined | null): v is Placeholder {
  return typeof v === 'object' && v !== null && 'placeholder' in v;
}

/** A placeholder's text for display: the "OWNER:" prefix is dropped, the "Owner input" tag says it. */
export function ownerText(s: string): string {
  return s.replace(/^\s*OWNER:\s*/i, '');
}

/** Plain text of a value; a placeholder reads "[Owner input: ...]" so it is never mistaken for a fact. */
export function textOf(v: Text | undefined | null): string {
  if (v === undefined || v === null) return '';
  return isPlaceholder(v) ? `[Owner input: ${ownerText(v.placeholder)}]` : v;
}

export type PlaceholderRef = { slideId: string; slideTitle: string; where: string; text: string };

/** Every owner-input gap in a deck: value placeholders and slide-level notes. */
export function collectPlaceholders(deck: Deck): PlaceholderRef[] {
  const out: PlaceholderRef[] = [];
  for (const s of deck.slides) {
    const add = (where: string, v: Text | undefined) => {
      if (isPlaceholder(v)) out.push({ slideId: s.id, slideTitle: s.title, where, text: v.placeholder });
    };
    if (s.placeholder) out.push({ slideId: s.id, slideTitle: s.title, where: 'slide', text: s.placeholder });
    add('subtitle', s.subtitle);
    s.bullets?.forEach((b, i) => add(`bullet ${i + 1}`, b));
    s.table?.rows.forEach((r, ri) => r.forEach((c, ci) => add(`table ${ri + 1}:${ci + 1}`, c)));
    s.stats?.forEach((st) => add(`stat "${st.label}"`, st.value));
    s.columns?.forEach((c) => c.bullets.forEach((b, i) => add(`${c.title} ${i + 1}`, b)));
  }
  return out;
}

export type ParseResult = { ok: true; deck: Deck } | { ok: false; errors: string[] };

/** Parse deck JSON (as stored in a ManagementDoc). Errors are human readable, one per issue. */
export function parseDeck(source: unknown): ParseResult {
  let raw: unknown = source;
  if (typeof source === 'string') {
    try {
      raw = JSON.parse(source);
    } catch (err) {
      return { ok: false, errors: [`Not valid JSON: ${(err as Error).message}`] };
    }
  }
  const result = DeckSchema.safeParse(raw);
  if (result.success) return { ok: true, deck: result.data };
  const slides = (raw as { slides?: Array<{ id?: unknown }> } | null)?.slides;
  return {
    ok: false,
    errors: result.error.issues.map((issue) => {
      const parts: string[] = [];
      issue.path.forEach((p, i) => {
        if (p === 'slides') return;
        if (issue.path[i - 1] === 'slides' && typeof p === 'number') {
          const id = Array.isArray(slides) ? slides[p]?.id : undefined;
          parts.push(`slide ${p + 1}${typeof id === 'string' ? ` (${id})` : ''}`);
          return;
        }
        parts.push(String(p));
      });
      return parts.length ? `${parts.join(' > ')}: ${issue.message}` : issue.message;
    }),
  };
}

export type ExportFormat = 'pptx' | 'docx' | 'pdf';

export const EXPORT_MIME: Record<ExportFormat, string> = {
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pdf: 'application/pdf',
};

/** `basefyio-<id>-<yyyy-mm-dd>.<ext>`, dated by the export day. */
export function exportFileName(deck: Deck, ext: ExportFormat, now = new Date()): string {
  return `basefyio-${deck.id}-${now.toISOString().slice(0, 10)}.${ext}`;
}

/**
 * The PDF uses the standard Helvetica font, which only covers Latin-1 reliably. This maps the
 * characters authors reach for (dashes, curly quotes, arrows) to safe equivalents.
 */
export function pdfSafe(s: string): string {
  return s
    .replace(/[–—−]/g, '-')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/…/g, '...')
    .replace(/•/g, '-')
    .replace(/€/g, 'EUR')
    .replace(/[→⟶]/g, '->')
    .replace(/←/g, '<-')
    .replace(/≥/g, '>=')
    .replace(/≤/g, '<=')
    .replace(/≈/g, '~')
    .replace(/[✓✔]/g, 'yes')
    .replace(/[^\u0000-ÿ]/g, '?');
}
