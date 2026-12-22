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
 */

export interface SearchRecord {
  href: string;
  anchor?: string;
  page: string;
  group: string;
  title: string;
  text: string;
  keywords?: string;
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
    let cut = Math.max(window.lastIndexOf(". "), window.lastIndexOf("? "), window.lastIndexOf("! "));
    if (cut < max * 0.5) cut = window.lastIndexOf(" ");
    if (cut < max * 0.5) cut = max;
    else cut += 1;
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest || out.length === 0) out.push(rest);
  return out;
}

const isAlnum = (c: string | undefined): boolean => !!c && /[a-z0-9]/i.test(c);
const isUpper = (c: string) => c !== c.toLowerCase();

/** Whether a word, or a camelCase part of one, starts at index `i` of the original text. */
function wordStartsAt(orig: string, i: number): boolean {
  if (i === 0) return true;
  const prev = orig[i - 1];
  if (!isAlnum(prev)) return true;
  return isUpper(orig[i]) && prev === prev.toLowerCase() && prev !== prev.toUpperCase();
}

/** Index of the first occurrence of `term` that starts a word, or -1; `whole` is set when a word also ends there. */
function findWord(orig: string, lower: string, term: string): { at: number; whole: boolean } | null {
  let from = 0;
  let best: { at: number; whole: boolean } | null = null;
  for (;;) {
    const at = lower.indexOf(term, from);
    if (at < 0) return best;
    if (wordStartsAt(orig, at)) {
      const end = at + term.length;
      const whole = !isAlnum(orig[end]) || (isUpper(orig[end]) && orig[end - 1] === orig[end - 1].toLowerCase());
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
        { orig: record.title, lower: record.title.toLowerCase(), weight: WEIGHTS.title },
        { orig: record.page, lower: record.page.toLowerCase(), weight: WEIGHTS.page },
        { orig: record.keywords ?? "", lower: (record.keywords ?? "").toLowerCase(), weight: WEIGHTS.keywords },
        { orig: record.text, lower: record.text.toLowerCase(), weight: WEIGHTS.text },
      ],
    }));
    preparedCache.set(records, p);
  }
  return p;
}

export function queryTerms(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean);
}

function snippetOf(text: string, terms: string[]): string {
  const lower = text.toLowerCase();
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
    if (record.title.toLowerCase().startsWith(terms[0])) score += 3;
    // A long section is several records: the best of them stands for the section.
    const key = `${record.href}#${record.anchor ?? ""}`;
    const hit = { record, score, snippet: snippetOf(record.text, terms) };
    const have = best.get(key);
    if (!have || have.score < hit.score) best.set(key, hit);
  }
  return [...best.values()].sort((a, b) => b.score - a.score).slice(0, MAX_HITS);
}

// ── Typo correction ────────────────────────────────────────────────────────

const vocabularyCache = new WeakMap<SearchRecord[], Map<string, number>>();
function vocabulary(records: SearchRecord[]): Map<string, number> {
  let v = vocabularyCache.get(records);
  if (!v) {
    v = new Map();
    for (const r of records) {
      for (const w of `${r.title} ${r.page} ${r.keywords ?? ""} ${r.text}`.toLowerCase().match(/[a-z][a-z0-9]{3,23}/g) ?? []) {
        v.set(w, (v.get(w) ?? 0) + 1);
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
function correct(records: SearchRecord[], term: string): string | null {
  if (term.length < 5 || !/^[a-z0-9]+$/.test(term)) return null;
  const vocab = vocabulary(records);
  if ([...vocab.keys()].some((w) => w.startsWith(term))) return null;
  const limit = term.length >= 8 ? 2 : 1;
  let bestWord: string | null = null;
  let bestDistance = limit + 1;
  let bestCount = 0;
  for (const [w, count] of vocab) {
    const d = distance(term, w, limit);
    if (d < bestDistance || (d === bestDistance && count > bestCount)) {
      bestWord = w;
      bestDistance = d;
      bestCount = count;
    }
  }
  return bestDistance <= limit ? bestWord : null;
}

export function searchDocs(records: SearchRecord[], query: string): SearchResult {
  const terms = queryTerms(query);
  if (!terms.length) return { hits: [] };
  const hits = run(records, terms);
  if (hits.length) return { hits };
  const fixed = terms.map((t) => correct(records, t) ?? t);
  if (fixed.every((t, i) => t === terms[i])) return { hits: [] };
  const again = run(records, fixed);
  return again.length ? { hits: again, correctedTo: fixed.join(" ") } : { hits: [] };
}
