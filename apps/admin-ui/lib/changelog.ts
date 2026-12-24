import fs from 'node:fs';
import path from 'node:path';
import { LOCALE_CODES } from '@basefyio/i18n';

export type ChangelogKind = 'feature' | 'bugfix' | 'improvement' | 'breaking';

export interface ChangelogEntry {
  slug: string;
  date: string;
  title: string;
  kind: ChangelogKind;
  version?: string;
  summary: string;
  body: string;
  /** Set when a language other than English was asked for: that language, or `en` for an entry without a translation. */
  lang?: string;
}

const CHANGELOG_DIR = path.join(process.cwd(), 'content', 'changelog');
/**
 * Translations by language, under the same file names (docs/ops/i18n-guards.md, "Long content"). Entries written from
 * 2026-12-23 on are translated; an older one, or a new one whose translation is still missing, is shown in English.
 */
const TRANSLATIONS_DIR = path.join(process.cwd(), 'content', 'changelog-i18n');

function parseFrontmatter(raw: string): { data: Record<string, string>; body: string } {
  if (!raw.startsWith('---')) return { data: {}, body: raw };
  const end = raw.indexOf('\n---', 3);
  if (end === -1) return { data: {}, body: raw };
  const header = raw.slice(3, end).trim();
  const body = raw.slice(end + 4).replace(/^\r?\n/, '');
  const data: Record<string, string> = {};
  for (const line of header.split(/\r?\n/)) {
    const m = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (m) data[m[1]] = m[2].trim().replace(/^"(.*)"$/, '$1');
  }
  return { data, body };
}

function vk(v: string | undefined): ChangelogKind {
  if (v === 'feature' || v === 'bugfix' || v === 'improvement' || v === 'breaking') return v;
  return 'improvement';
}

type Entries = Map<string, ChangelogEntry>;

/** The entries of one folder by file name. */
function readEntries(dir: string): Entries {
  const out: Entries = new Map();
  if (!fs.existsSync(dir)) return out;
  for (const file of fs.readdirSync(dir).filter((x) => x.endsWith('.md'))) {
    try {
      const raw = fs.readFileSync(path.join(dir, file), 'utf8');
      const { data, body } = parseFrontmatter(raw);
      if (!data.slug || !data.title || !data.date) continue;
      out.set(file, { slug: data.slug, date: data.date, title: data.title, kind: vk(data.kind), version: data.version || undefined, summary: data.summary || '', body });
    } catch {}
  }
  return out;
}

/** Newest first; on the same day the higher version wins, so the version badge and the "what's new" popup always show the latest release. */
function newestFirst(entries: ChangelogEntry[]): ChangelogEntry[] {
  const ver = (v?: string) => (v || '0').replace(/^v/, '').split('.').map((n) => Number(n) || 0);
  return entries.sort((a, b) => {
    if (a.date !== b.date) return a.date < b.date ? 1 : -1;
    const va = ver(a.version), vb = ver(b.version);
    for (let i = 0; i < 3; i++) if ((va[i] ?? 0) !== (vb[i] ?? 0)) return (vb[i] ?? 0) - (va[i] ?? 0);
    return a.slug < b.slug ? 1 : a.slug > b.slug ? -1 : 0;
  });
}

let englishEntries: Entries | null = null;

function readList(locale: string): ChangelogEntry[] {
  // Read once, so the lists of all languages share the English texts.
  const english = englishEntries ?? readEntries(CHANGELOG_DIR);
  if (process.env.NODE_ENV === 'production') englishEntries = english;
  if (locale === 'en') return newestFirst([...english.values()]);
  const translated = readEntries(path.join(TRANSLATIONS_DIR, locale));
  // Only the words come from the translation; the address, the date, the kind and the version are the entry's own.
  return newestFirst(
    [...english].map(([file, entry]) => {
      const words = translated.get(file);
      return words ? { ...entry, title: words.title, summary: words.summary, body: words.body, lang: locale } : { ...entry, lang: 'en' };
    }),
  );
}

/** The files are fixed per build, so a server reads them once per language; `next dev` reads them again. */
const lists = new Map<string, ChangelogEntry[]>();

/** Every entry, newest first, in `locale` where it is translated. Shared by all requests: do not change it. */
export function listChangelogEntries(locale = 'en'): ChangelogEntry[] {
  const lang = (LOCALE_CODES as readonly string[]).includes(locale) ? locale : 'en';
  let list = lists.get(lang);
  if (!list) {
    list = readList(lang);
    if (process.env.NODE_ENV === 'production') lists.set(lang, list);
  }
  return list;
}

export function getChangelogEntry(slug: string, locale = 'en'): ChangelogEntry | null {
  return listChangelogEntries(locale).find((e) => e.slug === slug) || null;
}

/** The answers of /api/changelog: the language is in the address, so a shared cache cannot mix two of them. */
export const CHANGELOG_CACHE = { 'Cache-Control': 'public, s-maxage=60, stale-while-revalidate=600' };

export function getLatestVersion(): string {
  const entries = listChangelogEntries();
  for (const e of entries) {
    if (e.version) return e.version;
  }
  return 'v1.0.0';
}

/** Escape HTML entities */
function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Process inline markdown: bold, italic, inline code, links, strikethrough */
function inlineMarkdown(text: string): string {
  let s = esc(text);
  // inline code (before bold/italic so backticks inside are safe)
  s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
  // bold + italic
  s = s.replace(/\*\*\*(.+?)\*\*\*/g, '<strong><em>$1</em></strong>');
  // bold
  s = s.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  // italic
  s = s.replace(/\*(.+?)\*/g, '<em>$1</em>');
  // strikethrough
  s = s.replace(/~~(.+?)~~/g, '<del>$1</del>');
  // links [text](url)
  s = s.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  return s;
}

/**
 * Render markdown to HTML with support for:
 * - Headings (## h2, ### h3, #### h4)
 * - Bold (**text**), italic (*text*), bold+italic (***text***)
 * - Inline code (`code`)
 * - Strikethrough (~~text~~)
 * - Links [text](url)
 * - Unordered lists (- item, * item)
 * - Ordered lists (1. item)
 * - Code blocks (```lang ... ```)
 * - Blockquotes (> text)
 * - Horizontal rules (---, ***)
 * - Paragraphs
 */
export function renderMarkdown(md: string): string {
  const lines = md.split(/\r?\n/);
  const html: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Skip empty lines
    if (!line.trim()) { i++; continue; }

    // Code block (```)
    const codeMatch = line.match(/^```(\w*)$/);
    if (codeMatch) {
      const lang = codeMatch[1];
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].startsWith('```')) {
        codeLines.push(esc(lines[i]));
        i++;
      }
      i++; // skip closing ```
      html.push(`<pre><code${lang ? ` class="language-${lang}"` : ''}>${codeLines.join('\n')}</code></pre>`);
      continue;
    }

    // Horizontal rule
    if (/^([-*_])\1{2,}\s*$/.test(line.trim())) {
      html.push('<hr>');
      i++;
      continue;
    }

    // Heading
    const headingMatch = line.match(/^(#{1,4})\s+(.*)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      html.push(`<h${level}>${inlineMarkdown(headingMatch[2])}</h${level}>`);
      i++;
      continue;
    }

    // Blockquote
    if (line.startsWith('> ')) {
      const quoteLines: string[] = [];
      while (i < lines.length && (lines[i].startsWith('> ') || lines[i].startsWith('>'))) {
        quoteLines.push(lines[i].replace(/^>\s?/, ''));
        i++;
      }
      html.push(`<blockquote>${quoteLines.map((l) => `<p>${inlineMarkdown(l)}</p>`).join('')}</blockquote>`);
      continue;
    }

    // Unordered list
    if (/^[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && (/^[-*]\s+/.test(lines[i]) || (items.length && /^\s+\S/.test(lines[i])))) {
        if (/^[-*]\s+/.test(lines[i])) items.push(lines[i].replace(/^[-*]\s+/, ''));
        else items[items.length - 1] += ' ' + lines[i].trim(); // indented continuation of the item above
        i++;
      }
      html.push('<ul>' + items.map((item) => `<li>${inlineMarkdown(item)}</li>`).join('') + '</ul>');
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && (/^\d+\.\s+/.test(lines[i]) || (items.length && /^\s+\S/.test(lines[i])))) {
        if (/^\d+\.\s+/.test(lines[i])) items.push(lines[i].replace(/^\d+\.\s+/, ''));
        else items[items.length - 1] += ' ' + lines[i].trim();
        i++;
      }
      html.push('<ol>' + items.map((item) => `<li>${inlineMarkdown(item)}</li>`).join('') + '</ol>');
      continue;
    }

    // Paragraph: collect consecutive non-empty, non-special lines
    const paraLines: string[] = [];
    while (i < lines.length && lines[i].trim() && !/^(#{1,4}\s|[-*]\s|>\s|\d+\.\s|```)/.test(lines[i]) && !/^([-*_])\1{2,}\s*$/.test(lines[i].trim())) {
      paraLines.push(lines[i]);
      i++;
    }
    if (paraLines.length) {
      // a soft line break is a space, so **bold** may span two source lines
      html.push(`<p>${inlineMarkdown(paraLines.join(' '))}</p>`);
    }
  }

  return html.join('\n');
}

const C_FEAT = 'bg-success-subtle text-success-text';
const C_BUG = 'bg-warning-subtle text-warning-text';
const C_IMP = 'bg-neutral-subtle text-neutral-text';
const C_BRK = 'bg-danger-subtle text-danger-text';

export const KIND_BADGE_CLASS: Record<ChangelogKind, string> = {
  feature: C_FEAT,
  bugfix: C_BUG,
  improvement: C_IMP,
  breaking: C_BRK,
};
