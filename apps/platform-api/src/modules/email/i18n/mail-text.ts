import { Logger } from '@nestjs/common';
import { getLocale } from '@basefyio/i18n';
import { IntlMessageFormat } from 'intl-messageformat';
import { escapeHtml } from '../html-to-text';
import { catalogMessage } from './mail-catalog';

/** HTML that is inserted as it is. */
export class RawHtml {
  constructor(readonly html: string) {}
  toString(): string {
    return this.html;
  }
}
export const raw = (html: string) => new RawHtml(html);

/** Strings are HTML-escaped (wrap in `raw` what already is HTML); a function draws a tag of the message. */
export type MailValues = Record<string, string | number | RawHtml | ((inner: string) => string)>;

export interface MailText {
  /** A message as HTML. */
  (key: string, values?: MailValues): string;
  /** A message as plain text: subjects. */
  text(key: string, values?: Record<string, string | number>): string;
}

const logger = new Logger('MailText');
const compiled = new Map<string, { source: string; format: IntlMessageFormat }>();
const reported = new Set<string>();

const NAMED: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '→': '&rarr;', '©': '&copy;' };
const escapeText = (s: string) => s.replace(/[&<>→©]/g, (c) => NAMED[c]);

function format(locale: string, key: string, values: Record<string, unknown>, literal: (s: string) => string): string | null {
  const source = catalogMessage(locale, key);
  if (source === undefined) return null;
  try {
    const id = `${locale} ${key}`;
    let entry = compiled.get(id);
    if (entry?.source !== source) {
      entry = { source, format: new IntlMessageFormat(source, getLocale(locale)?.intl ?? 'en') };
      compiled.set(id, entry);
    }
    return entry!.format
      .formatToParts(values as any)
      .map((p) => (typeof p.value === 'string' ? literal(p.value) : String(p.value)))
      .join('');
  } catch (err: any) {
    problem(locale, key, err?.message ?? String(err));
    return null;
  }
}

function problem(locale: string, key: string, reason: string): void {
  if (reported.has(`${locale} ${key}`)) return;
  reported.add(`${locale} ${key}`);
  logger.warn(`E-mail message ${key} (${locale}) cannot be used, English is sent instead: ${reason}`);
}

/** The messages of one language with English under them: a missing or broken translation gives the English text, never an error. */
export function mailText(locale: string, namespace: string): MailText {
  const read = (key: string, values: Record<string, unknown>, literal: (s: string) => string) => {
    const path = `${namespace}.${key}`;
    const own = locale === 'en' ? null : format(locale, path, values, literal);
    if (own !== null) return own;
    const english = format('en', path, values, literal);
    if (english === null) logger.error(`E-mail message ${path} does not exist in English`);
    return english ?? '';
  };
  const html = (key: string, values: MailValues = {}) => {
    const wrapped: Record<string, unknown> = { b: tag((inner) => `<strong>${inner}</strong>`) };
    for (const [name, v] of Object.entries(values)) {
      wrapped[name] = typeof v === 'string' ? raw(escapeHtml(v)) : typeof v === 'function' ? tag(v) : v;
    }
    return read(key, wrapped, escapeText);
  };
  return Object.assign(html, {
    text: (key: string, values: Record<string, string | number> = {}) => read(key, values, (s) => s),
  });
}

/** The words inside a tag arrive as text and values mixed: only the text still needs escaping. */
const tag = (draw: (inner: string) => string) => (chunks: unknown[]) =>
  raw(draw(chunks.map((c) => (typeof c === 'string' ? escapeText(c) : String(c))).join('')));
