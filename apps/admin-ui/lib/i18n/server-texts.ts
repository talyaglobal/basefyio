import type { ImportJobProgressEvent, TextCode, TextCodes } from '@/lib/types';
import { serverErrorText } from '@/lib/i18n/server-errors';
import { serverValues, type ServerParams } from '@/lib/i18n/server-values';

/** `t` of the `serverTexts` catalog. Its keys are the codes of the API, known at run time only. */
export type ServerTextTranslator = ((key: string, values: ServerParams) => string) & { has(key: string): boolean };

const MAX_NESTING = 4;

const own = <T,>(map: Record<string, T> | undefined, key: string): T | undefined =>
  map && Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined;

/**
 * A line of the API in the language of the interface: the catalog text of its code. Without a code, with one that has
 * no text here, or with a value missing it is the English line itself, as is every line while `t` is not loaded.
 * The reason a job failed can be one a refused request has too: its text is in the serverErrors catalog.
 */
export function serverText(english: string, code: TextCode | null | undefined, t: ServerTextTranslator | null, depth = 0): string {
  if (!t || !code || typeof code.code !== 'string' || !/^\w+$/.test(code.code)) return english;
  const values = serverValues(code.params ?? {});
  if (!t.has(code.code)) return serverErrorText(code.code, values) ?? english;
  if (depth < MAX_NESTING) {
    for (const [name, inner] of Object.entries(code.nested ?? {})) values[name] = serverText(String(values[name] ?? ''), inner, t, depth + 1);
  }
  const shown = t(code.code, values);
  // A message that cannot be written answers with its key.
  return shown && shown !== `serverTexts.${code.code}` ? shown : english;
}

type Doc = Record<string, unknown>;
const isDoc = (v: unknown): v is Doc => !!v && typeof v === 'object' && !Array.isArray(v);

export interface ServerTexts {
  /** One text with its code beside it (`detail` and `detailCode`). */
  text(english: string, code?: TextCode | null): string;
  /** A line of a report that carries `textCodes`. */
  line(english: string, codes?: TextCodes): string;
  /**
   * A copy of a report (an import's result, a listing of a source) with its lines in the language of the interface.
   * For showing only: what is stored, sent back to the API or read by code stays the English original.
   */
  report<T>(report: T): T;
  /** A progress event with its `detail` in the language of the interface. */
  progress<T extends Partial<Pick<ImportJobProgressEvent, 'detail' | 'detailCode'>>>(event: T): T;
}

export function serverTexts(translator: () => ServerTextTranslator | null): ServerTexts {
  const text: ServerTexts['text'] = (english, code) => serverText(english, code, translator());
  const line: ServerTexts['line'] = (english, codes) => text(english, own(codes, english));

  function report<T>(source: T): T {
    if (!isDoc(source) || !isDoc(source.textCodes)) return source;
    const codes = source.textCodes as unknown as TextCodes;
    const shown = (v: unknown) => (typeof v === 'string' ? line(v, codes) : v);
    const rows = (list: unknown, field: string) => (Array.isArray(list) ? list.map((r) => (isDoc(r) ? { ...r, [field]: shown(r[field]) } : r)) : list);
    const out: Doc = { ...source };
    if (Array.isArray(out.warnings)) out.warnings = out.warnings.map(shown);
    if (out.writeWarning) out.writeWarning = shown(out.writeWarning);
    if (out.notMigrated) out.notMigrated = rows(out.notMigrated, 'reason');
    if (out.tables) out.tables = rows(out.tables, 'note');
    if (out.badRowsSample) out.badRowsSample = rows(out.badRowsSample, 'reason');
    if (isDoc(out.proposal)) {
      const { notes, notMigrated } = out.proposal;
      out.proposal = {
        ...out.proposal,
        ...(notMigrated ? { notMigrated: rows(notMigrated, 'reason') } : {}),
        ...(Array.isArray(notes) ? { notes: notes.map(shown) } : {}),
      };
    }
    return out as T;
  }

  return {
    text,
    line,
    report,
    progress: (event) => (event.detail ? { ...event, detail: text(event.detail, event.detailCode) } : event),
  };
}
