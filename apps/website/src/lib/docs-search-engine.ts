/*
 * The docs search, as pure functions: no DOM, no fetch. components/docs/docs-search.tsx fetches
 * the index (/api/docs-search) and calls these; src/lib/docs-search-engine.test.ts holds the
 * queries that must keep working.
 *
 * A term matches at the start of a word (or of a camelCase part), so "sse" no longer finds
 * "passes" and "join" finds "join" and "joined", not "enjoy". A whole word scores more than a
 * prefix. Every term must match (in the title, the page name, the keywords or the text).
 * When nothing matches, a term that is not a word anywhere in the docs is corrected to the
 * nearest word that is (one letter off, two for long words): "conection" finds "connection".
 *
 * Every language: accents and the Turkish ı/İ do not have to be typed ("baglanti" finds "bağlantı"), and in Chinese,
 * Japanese and Korean, which run words together, a term matches anywhere.
 */

export interface SearchRecord {
  href: string;
  anchor?: string;
  page: string;
  group: string;
  title: string;
  text: string;
  keywords?: string;
  /** "en" on an English record in the index of another language: the page has no translation. */
  lang?: string;
}

export interface Hit {
  record: SearchRecord;
  score: number;
  snippet: string;
}

export interface SearchResult {
  hits: Hit[];
  /** The query as searched, when a typo was corrected ("connection" for "conection"). */
  correctedTo?: string;
}

const MAX_HITS = 12;
/** How much text one search record holds; longer sections become several records. */
export const CHUNK_LENGTH = 1200;

/** Splits text into pieces of about `max` characters, cut at the end of a sentence or at a space, so no section is cut off. */
export function chunkText(text: string, max = CHUNK_LENGTH): string[] {
  const out: string[] = [];
  let rest = text.trim();
  while (rest.length > max) {
    const window = rest.slice(0, max);
    let cut = Math.max(...[". ", "? ", "! ", "。", "？", "！", "।"].map((end) => window.lastIndexOf(end)));
    if (cut < max * 0.5) cut = window.lastIndexOf(" ");
    if (cut < max * 0.5) cut = max;
    else cut += 1;
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest || out.length === 0) out.push(rest);
  return out;
}

const isAlnum = (c: string | undefined): boolean => !!c && /[\p{L}\p{N}\p{M}]/u.test(c);
const isUpper = (c: string) => c !== c.toLowerCase();
/** Scripts written without spaces between words, or with endings attached to them. */
const isDense = (c: string | undefined): boolean => !!c && /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}ー]/u.test(c);

const folds = new Map<string, string>([["ı", "i"]]);
/** Lower case without accents, for Latin, Greek and Cyrillic letters. One character stays one, so positions hold in the original. */
export function fold(text: string): string {
  if (/^[\x00-\x7f]*$/.test(text)) return text.toLowerCase();
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    let f = folds.get(c);
    if (f === undefined) {
      const lower = c.toLowerCase();
      const base = lower.normalize("NFD").replace(/\p{M}/gu, "");
      f = /^[a-z\u0370-\u04ff]$/.test(base) ? base : lower.length === 1 ? lower : c;
      folds.set(c, f);
    }
    out += f;
  }
  return out;
}

/** Whether a word, or a camelCase part of one, starts at index `i` of the original text. */
function wordStartsAt(orig: string, i: number): boolean {
  if (i === 0) return true;
  const prev = orig[i - 1];
  if (!isAlnum(prev) || isDense(prev) || isDense(orig[i])) return true;
  return isUpper(orig[i]) && prev === prev.toLowerCase() && prev !== prev.toUpperCase();
}

/** Whether a word, or a camelCase part of one, ends before index `end`. */
function wordEndsAt(orig: string, end: number): boolean {
  const next = orig[end];
  if (!isAlnum(next) || isDense(next) || isDense(orig[end - 1])) return true;
  return isUpper(next) && orig[end - 1] === orig[end - 1].toLowerCase();
}

/** Index of the first occurrence of `term` that starts a word, or -1; `whole` is set when a word also ends there. */
function findWord(orig: string, lower: string, term: string): { at: number; whole: boolean } | null {
  let from = 0;
  let best: { at: number; whole: boolean } | null = null;
  for (;;) {
    const at = lower.indexOf(term, from);
    if (at < 0) return best;
    if (wordStartsAt(orig, at)) {
      const whole = wordEndsAt(orig, at + term.length);
      if (whole) return { at, whole };
      best ??= { at, whole };
    }
    from = at + 1;
  }
}

interface Prepared {
  record: SearchRecord;
  fields: Array<{ orig: string; lower: string; weight: number }>;
}

const WEIGHTS = { title: 12, page: 6, keywords: 4, text: 1 };

const preparedCache = new WeakMap<SearchRecord[], Prepared[]>();
function prepare(records: SearchRecord[]): Prepared[] {
  let p = preparedCache.get(records);
  if (!p) {
    p = records.map((record) => ({
      record,
      fields: [
        { orig: record.title, lower: fold(record.title), weight: WEIGHTS.title },
        { orig: record.page, lower: fold(record.page), weight: WEIGHTS.page },
        { orig: record.keywords ?? "", lower: fold(record.keywords ?? ""), weight: WEIGHTS.keywords },
        { orig: record.text, lower: fold(record.text), weight: WEIGHTS.text },
      ],
    }));
    preparedCache.set(records, p);
  }
  return p;
}

export function queryTerms(query: string): string[] {
  return fold(query).split(/\s+/).filter(Boolean);
}

/** The text cut at every match of the query, for the bold parts of a result. */
export function markMatches(text: string, query: string): Array<{ text: string; match: boolean }> {
  const terms = queryTerms(query).sort((a, b) => b.length - a.length);
  const lower = fold(text);
  const out: Array<{ text: string; match: boolean }> = [];
  let from = 0;
  for (let i = 0; i < text.length; ) {
    const term = terms.find((t) => lower.startsWith(t, i));
    if (!term || !wordStartsAt(text, i)) {
      i++;
      continue;
    }
    if (i > from) out.push({ text: text.slice(from, i), match: false });
    out.push({ text: text.slice(i, i + term.length), match: true });
    i += term.length;
    from = i;
  }
  if (from < text.length) out.push({ text: text.slice(from), match: false });
  return out;
}

function snippetOf(text: string, terms: string[]): string {
  const lower = fold(text);
  const orig = text;
  const at =
    terms
      .map((t) => findWord(orig, lower, t)?.at ?? -1)
      .filter((i) => i >= 0)
      .sort((a, b) => a - b)[0] ?? 0;
  const start = Math.max(0, at - 60);
  const out = text.slice(start, start + 180);
  return `${start > 0 ? "…" : ""}${out}${start + 180 < text.length ? "…" : ""}`;
}

function run(records: SearchRecord[], terms: string[]): Hit[] {
  const best = new Map<string, Hit>();
  for (const { record, fields } of prepare(records)) {
    let score = 0;
    let all = true;
    for (const term of terms) {
      let s = 0;
      for (const f of fields) {
        const m = f.lower ? findWord(f.orig, f.lower, term) : null;
        if (m) s += f.weight * (m.whole ? 1.5 : 1);
      }
      if (s === 0) {
        all = false;
        break;
      }
      score += s;
    }
    if (!all) continue;
    if (!record.anchor) score += 2;
    if (fold(record.title).startsWith(terms[0])) score += 3;
    // A long section is several records: the best of them stands for the section.
    const key = `${record.href}#${record.anchor ?? ""}`;
    const hit = { record, score, snippet: snippetOf(record.text, terms) };
    const have = best.get(key);
    if (!have || have.score < hit.score) best.set(key, hit);
  }
  return [...best.values()].sort((a, b) => b.score - a.score).slice(0, MAX_HITS);
}

// ── Typo correction ────────────────────────────────────────────────────────

/** Every word of the docs as it is compared, with how often it occurs and how it is written. */
type Vocabulary = Map<string, { count: number; written: string }>;
const vocabularyCache = new WeakMap<SearchRecord[], Vocabulary>();
function vocabulary(records: SearchRecord[]): Vocabulary {
  let v = vocabularyCache.get(records);
  if (!v) {
    v = new Map();
    for (const r of records) {
      for (const written of `${r.title} ${r.page} ${r.keywords ?? ""} ${r.text}`.match(/\p{L}[\p{L}\p{M}\p{N}]{3,23}/gu) ?? []) {
        const w = fold(written);
        const known = v.get(w);
        if (known) known.count++;
        else v.set(w, { count: 1, written: written.toLowerCase() });
      }
    }
    vocabularyCache.set(records, v);
  }
  return v;
}

/** Edit distance with one swap of neighbours counted as one edit; gives up above `limit`. */
function distance(a: string, b: string, limit: number): number {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  const prev2: number[] = [];
  let prev: number[] = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      let d = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d = Math.min(d, prev2[j - 2] + 1);
      cur[j] = d;
      rowMin = Math.min(rowMin, d);
    }
    if (rowMin > limit) return limit + 1;
    prev2.splice(0, prev2.length, ...prev);
    prev = cur;
  }
  return prev[b.length];
}

/** The nearest docs word for a term that is not one, or null. Terms under 5 characters are never corrected. */
function correct(records: SearchRecord[], term: string): { term: string; written: string } | null {
  if (term.length < 5 || !/^[\p{L}\p{M}\p{N}]+$/u.test(term) || [...term].some(isDense)) return null;
  const vocab = vocabulary(records);
  if ([...vocab.keys()].some((w) => w.startsWith(term))) return null;
  const limit = term.length >= 8 ? 2 : 1;
  let bestWord: string | null = null;
  let bestDistance = limit + 1;
  let bestCount = 0;
  for (const [w, { count }] of vocab) {
    const d = distance(term, w, limit);
    if (d < bestDistance || (d === bestDistance && count > bestCount)) {
      bestWord = w;
      bestDistance = d;
      bestCount = count;
    }
  }
  return bestWord && bestDistance <= limit ? { term: bestWord, written: vocab.get(bestWord)!.written } : null;
}

export function searchDocs(records: SearchRecord[], query: string): SearchResult {
  const terms = queryTerms(query);
  if (!terms.length) return { hits: [] };
  const hits = run(records, terms);
  if (hits.length) return { hits };
  const fixed = terms.map((t) => correct(records, t) ?? { term: t, written: t });
  if (fixed.every((t, i) => t.term === terms[i])) return { hits: [] };
  const again = run(records, fixed.map((t) => t.term));
  return again.length ? { hits: again, correctedTo: fixed.map((t) => t.written).join(" ") } : { hits: [] };
}
