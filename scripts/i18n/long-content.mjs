#!/usr/bin/env node
// Long texts and their translations: documentation pages, changelog entries, blog posts and the records of the
// SEO pages. Node 20+, no dependencies. Used by scripts/i18n-verify.mjs; the command line is for translators:
//   node scripts/i18n/long-content.mjs --source docs/auth        the English text to translate (every heading with its id)
//   node scripts/i18n/long-content.mjs --batches 6000 [--locales tr] [--json]   what is missing or stale, in batches of words
//   node scripts/i18n/long-content.mjs --manifest [--check]      write (or check) the list of translated pages
//   node scripts/i18n/long-content.mjs --lock [--locales tr] [--accept-unchanged]   record what was translated from what
// Where a translation lives, and the rules it must meet: docs/ops/i18n-guards.md, "Long content".

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkBold, checkTerms, checkWording, hash } from './wording.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const REGISTRY = readJson(path.join(REPO, 'packages/i18n/data/locales.json'));
const LOCALES = REGISTRY.locales.map((l) => l.code).filter((l) => l !== 'en');

/** Entries of the changelog and the blog are translated from this day on (owner, 2026-12-23); older ones stay English. */
export const TRANSLATED_FROM = '2026-12-23';

const SITE = 'apps/website/content/i18n';
const CHANGELOG = 'apps/admin-ui/content/changelog-i18n';
const record = { app: 'website', format: 'record', ext: '.json', ids: false, base: SITE };

/**
 * `source`: the folder of the English files; `base`: the folder of the translations, by language. `translate`: the
 * front matter keys that hold text, all others are copied as they are. `ids`: headings carry the English anchor.
 */
export const KINDS = {
  docs: { app: 'website', format: 'markdown', ext: '.mdx', source: 'apps/website/content/docs', base: SITE, ids: true, translate: ['title', 'heading', 'description', 'nav', 'keywords'] },
  blog: { app: 'website', format: 'markdown', ext: '.mdx', source: 'apps/website/src/content/blog', base: SITE, ids: false, dated: true, translate: ['title', 'description', 'tags'] },
  changelog: { app: 'admin-ui', format: 'markdown', ext: '.md', source: 'apps/admin-ui/content/changelog', base: CHANGELOG, flat: true, ids: false, dated: true, translate: ['title', 'summary'] },
  compare: { ...record, source: 'apps/website/content/records/compare' },
  guides: { ...record, source: 'apps/website/content/records/guides' },
  learn: { ...record, source: 'apps/website/content/records/learn' },
  integrations: { ...record, source: 'apps/website/content/records/integrations' },
  'use-cases': { ...record, source: 'apps/website/content/records/use-cases' },
  'function-templates': { ...record, source: 'apps/website/content/records/function-templates' },
};

const EVERY_LEGAL_PAGE = ['updated', 'binding', 'company'];
/** Long pages whose text is in the message catalogs. One is offered in a language when all of its messages are there. */
export const CATALOG_PAGES = [
  { kind: 'legal', slug: 'privacy', namespace: 'legal', groups: [...EVERY_LEGAL_PAGE, 'privacy'] },
  { kind: 'legal', slug: 'terms', namespace: 'legal', groups: [...EVERY_LEGAL_PAGE, 'terms'] },
  { kind: 'legal', slug: 'subprocessors', namespace: 'legal', groups: ['updated', 'binding', 'subprocessors'] },
  { kind: 'legal', slug: 'careers-privacy', namespace: 'legal', groups: [...EVERY_LEGAL_PAGE, 'careersPrivacy'] },
  { kind: 'guides', slug: 'best-backend-database-for-startups', namespace: 'startupGuide', groups: [''] },
];

export const MANIFEST = 'apps/website/src/lib/i18n/translated.generated.ts';

const translationFile = (kind, locale, name) => (KINDS[kind].flat ? `${KINDS[kind].base}/${locale}/${name}` : `${KINDS[kind].base}/${locale}/${kind}/${name}`);
const lockFile = (kind, locale) => (KINDS[kind].flat ? `${KINDS[kind].base}/.lock/${locale}.json` : `${KINDS[kind].base}/.lock/${locale}/${kind}.json`);

// ---------- reading a page ----------

/** The front matter as [key, text as written] pairs, and the body. */
export function splitPage(raw) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(raw);
  if (!m) return { data: [], body: raw };
  const data = [];
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (kv) data.push([kv[1], kv[2].trim()]);
    else if (data.length && line.trim()) data.at(-1)[1] += `\n${line.trim()}`;
  }
  return { data, body: raw.slice(m[0].length) };
}

const unquoted = (v) => v.replace(/^"([\s\S]*)"$/, '$1').replace(/^'([\s\S]*)'$/, '$1');

/** The slug the site gives a heading without an id of its own: the same rules as src/lib/docs/plugins.ts (a site test compares them). */
function slugify(text) {
  return text.toLowerCase().trim().replace(/[^\p{L}\p{N}\s-]/gu, '').replace(/\s+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
}

const HEADING_ID = /\s*\\\{#([a-z0-9][a-z0-9-]*)\\\}\s*$/;

/** A heading as the reader sees it: no components, no marks, no id. */
const headingText = (text) =>
  text
    .replace(HEADING_ID, '')
    .replace(/<[A-Z][^>]*\/>/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*`]/g, '')
    .replace(/(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, '')
    .replace(/\\([\\{}[\]*_`#<>])/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .trim();

const counted = (list) => {
  const m = new Map();
  for (const x of list) m.set(x, (m.get(x) ?? 0) + 1);
  return m;
};

const DIVIDER = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

/** What a body is made of, for the comparison: everything but its sentences. */
export function outline(body) {
  const lines = body.split(/\r?\n/);
  const fences = [];
  const headings = [];
  const shape = [];
  const prose = [];
  const sections = [{ id: 'start', text: '' }];
  const seen = new Map();
  let paragraphs = 0;
  let blank = true;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = /^(\s*)(`{3,}|~{3,})/.exec(line);
    if (fence) {
      const from = i;
      while (++i < lines.length && !new RegExp(`^\\s*${fence[2][0]}{${fence[2].length},}\\s*$`).test(lines[i]));
      const block = lines.slice(from, i + 1).join('\n');
      fences.push(block);
      shape.push('code block');
      sections.at(-1).text += `${block}\n`;
      blank = true;
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      const explicit = HEADING_ID.exec(heading[2])?.[1] ?? null;
      let id = explicit;
      if (level === 2 || level === 3) {
        const base = explicit ?? (slugify(headingText(heading[2])) || 'section');
        const n = seen.get(base) ?? 0;
        seen.set(base, n + 1);
        id = explicit ?? (n ? `${base}-${n}` : base);
      }
      headings.push({ level, text: headingText(heading[2]), explicit, id, line: i });
      shape.push(`heading ${level}`);
      sections.push({ id: id ?? `heading-${headings.length}`, text: `${line}\n` });
      prose.push(line.replace(HEADING_ID, ''));
      blank = true;
      continue;
    }
    sections.at(-1).text += `${line}\n`;
    prose.push(line);
    if (!line.trim()) {
      blank = true;
      continue;
    }
    const indent = /^\s*/.exec(line)[0].length;
    const deep = indent ? ` (indented)` : '';
    if (/^\s*[-*+]\s+/.test(line)) shape.push(`list item${deep}`);
    else if (/^\s*\d+[.)]\s+/.test(line)) shape.push(`numbered item${deep}`);
    else if (/^\s*\|/.test(line)) shape.push(DIVIDER.test(line) ? 'table rule' : `table row of ${line.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).length}`);
    else if (/^\s*>/.test(line)) { if (shape.at(-1) !== 'quote') shape.push('quote'); }
    else if (/^\s*<\/?[A-Z]/.test(line)) shape.push(/^\s*<\/?[A-Za-z]+/.exec(line)[0].trim());
    else if (/^\s*([-*_])\1{2,}\s*$/.test(line)) shape.push('rule');
    else if (blank && !indent) paragraphs++;
    blank = false;
  }
  const text = prose.join('\n');
  const code = [...text.matchAll(/(`+)([\s\S]*?[^`])\1(?!`)/g)].map((m) => m[2].replace(/\s+/g, ' '));
  const bare = text.replace(/(`+)([\s\S]*?[^`])\1(?!`)/g, ' ');
  return {
    fences,
    headings,
    shape,
    paragraphs,
    sections,
    code: counted(code),
    links: counted([...text.matchAll(/\]\(((?:[^()\s]|\([^()]*\))+)(?:\s+"[^"]*")?\)/g)].map((m) => m[1])),
    placeholders: counted([...text.matchAll(/\{\{\w+\}\}/g)].map((m) => m[0])),
    components: counted([...bare.matchAll(/<\/?[A-Za-z][\w.]*[^>]*>/g)].map((m) => m[0].replace(/\s+label="[^"]*"/, ' label').replace(/\s+/g, ' '))),
    text,
    bare,
  };
}

// ---------- pages ----------

const filesIn = (dir, ext) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(ext)).sort() : []);

/** Every English text that gets translated, by kind: [{ kind, app, slug, name, file, text, words }]. */
export function sourcePages(root = REPO) {
  return Object.entries(KINDS).flatMap(([kind, k]) =>
    filesIn(path.join(root, k.source), k.ext).flatMap((name) => {
      const text = fs.readFileSync(path.join(root, k.source, name), 'utf8');
      let slug = name.slice(0, -k.ext.length);
      if (k.dated) {
        const data = Object.fromEntries(splitPage(text).data.map(([key, v]) => [key, unquoted(v)]));
        if (!(data.date >= TRANSLATED_FROM) || data.draft === 'true') return [];
        if (k.flat) slug = data.slug ?? slug;
      }
      return [{ kind, app: k.app, slug, name, file: `${k.source}/${name}`, text, words: wordsOf(kind, text) }];
    }),
  );
}

/** The words a translator writes: front matter and prose, not the code blocks. */
function wordsOf(kind, text) {
  const count = (s) => s.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
  if (KINDS[kind].format === 'record') return count(Object.values(JSON.parse(text)).join(' '));
  const { data, body } = splitPage(text);
  return count(data.filter(([key]) => KINDS[kind].translate.includes(key)).map(([, v]) => v).join(' ')) + count(outline(body).text);
}

/** The parts of a page by name, so that a stale page can say which of them changed. */
function partsOf(kind, text) {
  if (KINDS[kind].format === 'record') return JSON.parse(text);
  const { data, body } = splitPage(text);
  const front = data.filter(([key]) => KINDS[kind].translate.includes(key)).map(([key, v]) => [`front matter: ${key}`, v]);
  return Object.fromEntries([...front, ...outline(body).sections.filter((s) => s.text.trim()).map((s) => [KINDS[kind].ids || s.id === 'start' ? `#${s.id}` : s.id, s.text.trim()])]);
}

/** The English text as a translator gets it: every heading that has an anchor says so. */
export function withHeadingIds(page) {
  if (!KINDS[page.kind].ids) return page.text;
  const { body } = splitPage(page.text);
  const lines = body.split('\n');
  for (const h of outline(body).headings) if (h.id && !h.explicit) lines[h.line] = `${lines[h.line].trimEnd()} \\{#${h.id}\\}`;
  return page.text.slice(0, page.text.length - body.length) + lines.join('\n');
}

// ---------- comparison ----------

function compareCounts(what, a, b, errors) {
  const all = new Set([...a.keys(), ...b.keys()]);
  const wrong = [...all].filter((x) => (a.get(x) ?? 0) !== (b.get(x) ?? 0));
  if (wrong.length) errors.push(`${what} differ: ${wrong.slice(0, 4).map((x) => `${x} (${b.get(x) ?? 0} instead of ${a.get(x) ?? 0})`).join(', ')}${wrong.length > 4 ? ` and ${wrong.length - 4} more` : ''}`);
}

/** Wording problems the English text does not have itself. */
function wordingOf(source, target) {
  const own = new Set(checkWording(source).map((m) => m.slice(0, 24)));
  const terms = checkTerms(source, target);
  return { errors: [...checkWording(target).filter((m) => !own.has(m.slice(0, 24))), ...terms.errors], warnings: terms.warnings };
}

const DENSE = new Set(['zh-Hans', 'ja', 'ko']);
function lengthOf(source, target, locale) {
  if (source.length < 60) return [];
  const ratio = target.length / source.length;
  if (ratio > 2.2) return [`${ratio.toFixed(1)} times as long as the English text`];
  return ratio < (DENSE.has(locale) ? 0.2 : 0.5) ? [`only ${Math.round(ratio * 100)}% as long as the English text`] : [];
}
const sameSentence = (a, b) => a === b && a.split(/\s+/).filter((w) => /^\p{L}+[,.;:]?$/u.test(w)).length >= 6;

/** Differences between an English text and its translation that a reader would notice: { errors, warnings }. */
export function compareLong(kind, source, target, locale) {
  const errors = [];
  const warnings = [];
  const k = KINDS[kind];
  const add = (where, { errors: e = [], warnings: w = [] }) => {
    errors.push(...e.map((m) => `${where}: ${m}`));
    warnings.push(...w.map((m) => `${where}: ${m}`));
  };

  if (k.format === 'record') {
    const a = JSON.parse(source);
    let b;
    try {
      b = JSON.parse(target);
    } catch (e) {
      return { errors: [e.message], warnings };
    }
    if (!b || typeof b !== 'object' || Array.isArray(b)) return { errors: ['must be an object of texts'], warnings };
    for (const key of Object.keys(b)) if (!Object.hasOwn(a, key)) errors.push(`${key}: not in the English record`);
    for (const [key, text] of Object.entries(a)) {
      const value = b[key];
      if (typeof value !== 'string' || !value.trim()) {
        errors.push(`${key}: ${Object.hasOwn(b, key) ? 'empty value' : 'missing'}`);
        continue;
      }
      add(key, wordingOf(text, value));
      add(key, { warnings: [...lengthOf(text, value, locale), ...(sameSentence(text, value) ? ['still the English text'] : [])] });
    }
    return { errors, warnings };
  }

  const a = splitPage(source);
  const b = splitPage(target);
  const keysA = a.data.map(([key]) => key).join(', ');
  const keysB = b.data.map(([key]) => key).join(', ');
  if (keysA !== keysB) errors.push(`front matter keys differ: expected ${keysA || 'none'}; found ${keysB || 'none'}`);
  const values = Object.fromEntries(b.data);
  for (const [key, text] of a.data) {
    const value = values[key];
    if (value === undefined) continue;
    if (!k.translate.includes(key)) {
      if (value !== text) errors.push(`front matter ${key} is not translated: expected ${text}`);
      continue;
    }
    if (!unquoted(value).trim()) errors.push(`front matter ${key} is empty`);
    // The dashboard reads a changelog value as it stands: an escaped quote would show its backslash.
    if (k.flat) {
      if (/\\"/.test(value)) errors.push(`front matter ${key}: use typographic quotes, a \\" is printed with its backslash`);
      if (/^"/.test(value) !== /"$/.test(value)) errors.push(`front matter ${key}: unbalanced double quotes`);
    // The readers of the other files know three spellings: "text", ["a","b"] and bare text without a colon or a quote.
    } else if (/^["[]/.test(text) || /^["[]/.test(value)) {
      try {
        const parsed = JSON.parse(value);
        if (Array.isArray(parsed) !== text.startsWith('[')) errors.push(`front matter ${key}: a list stays a list, a text stays a text`);
      } catch {
        errors.push(`front matter ${key} must be written as ${text.startsWith('[') ? '["…","…"]' : '"…"'}, with \\" for a straight quote inside`);
      }
    } else if (/: |\s#|^['&*!|>%@`{]/.test(value)) errors.push(`front matter ${key}: put the text in straight double quotes`);
    add(`front matter ${key}`, wordingOf(unquoted(text), unquoted(value)));
  }

  const x = outline(a.body);
  const y = outline(b.body);
  const levels = (o) => o.headings.map((h) => '#'.repeat(h.level)).join(' ');
  if (levels(x) !== levels(y)) errors.push(`headings differ: expected ${x.headings.length} (${levels(x)}), found ${y.headings.length} (${levels(y)})`);
  else if (k.ids) {
    x.headings.forEach((h, i) => {
      if (h.id && y.headings[i].explicit !== h.id) errors.push(`heading "${y.headings[i].text}" must end with the English anchor \\{#${h.id}\\}`);
    });
  }
  if (x.fences.length !== y.fences.length) errors.push(`code blocks differ: expected ${x.fences.length}, found ${y.fences.length}`);
  else x.fences.forEach((f, i) => { if (f !== y.fences[i]) errors.push(`code block ${i + 1} is not the English one byte for byte: ${f.split('\n')[0].trim()}`); });
  compareCounts('link targets', x.links, y.links, errors);
  compareCounts('code in the text', x.code, y.code, errors);
  compareCounts('{{PLACEHOLDERS}}', x.placeholders, y.placeholders, errors);
  compareCounts('components', x.components, y.components, errors);
  if (x.shape.join('\n') !== y.shape.join('\n')) {
    const at = x.shape.findIndex((s, i) => s !== y.shape[i]);
    const i = at < 0 ? x.shape.length : at;
    errors.push(`the blocks differ from number ${i + 1} on: expected ${x.shape[i] ?? 'the end'}, found ${y.shape[i] ?? 'the end'}`);
  }
  // Fenced code is printed as written; only the prose is read for marks.
  warnings.push(...checkBold(b.body.replace(/^[ \t]*(```|~~~)[\s\S]*?^[ \t]*\1[ \t]*$/gm, '')));
  if (x.paragraphs !== y.paragraphs) warnings.push(`${y.paragraphs} paragraphs, the English text has ${x.paragraphs}`);

  const parts = Object.values(Object.fromEntries(x.sections.map((s) => [s.id, s.text])));
  const theirs = y.sections.map((s) => s.text);
  if (x.sections.length === y.sections.length) {
    x.sections.forEach((s, i) => {
      const from = outline(s.text).bare;
      const to = outline(y.sections[i].text).bare;
      if (!from.trim()) return;
      const where = s.id === 'start' ? 'before the first heading' : k.ids ? `#${s.id}` : `under heading ${i}`;
      add(where, wordingOf(from, to));
      add(where, { warnings: lengthOf(from.trim(), to.trim(), locale) });
      const english = new Set(from.split('\n').map((l) => l.trim()));
      const left = to.split('\n').find((l) => english.has(l.trim()) && sameSentence(l.trim(), l.trim()));
      if (left) add(where, { warnings: [`still English: ${left.trim().slice(0, 60)}`] });
    });
  } else add('the page', wordingOf(parts.join('\n'), theirs.join('\n')));
  return { errors, warnings };
}

// ---------- the whole tree ----------

const localesOf = (root, base) =>
  fs.existsSync(path.join(root, base)) ? fs.readdirSync(path.join(root, base), { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => e.name) : [];
const readLock = (root, kind, locale) => (fs.existsSync(path.join(root, lockFile(kind, locale))) ? readJson(path.join(root, lockFile(kind, locale))) : {});

/**
 * Compares every long text with its translations. A page without a translation is `missing`, one whose English text
 * changed since (or that was never locked) is `stale`: { problems, todo: [{ app, locale, kind, slug, … }] }.
 */
export function verifyLong({ root = REPO, locales = null, apps = null } = {}) {
  const problems = [];
  const todo = [];
  const pages = sourcePages(root).filter((p) => !apps || apps.includes(p.app));
  const bases = [...new Set(Object.values(KINDS).filter((k) => !apps || apps.includes(k.app)).map((k) => k.base))];
  const present = [...new Set(bases.flatMap((b) => localesOf(root, b)))];
  for (const b of bases) for (const l of localesOf(root, b)) if (!LOCALES.includes(l)) problems.push({ level: 'error', file: `${b}/${l}`, key: null, message: 'not a locale of packages/i18n' });
  const wanted = (locales ?? present).filter((l) => LOCALES.includes(l));

  for (const locale of wanted) {
    // A file nobody shows: its English page is gone, renamed, or older than the first translated one.
    for (const [kind, k] of Object.entries(KINDS)) {
      if (apps && !apps.includes(k.app)) continue;
      const known = new Set(pages.filter((p) => p.kind === kind).map((p) => p.name));
      const dir = path.dirname(translationFile(kind, locale, 'x'));
      for (const name of filesIn(path.join(root, dir), '')) if (!known.has(name)) problems.push({ level: 'error', file: `${dir}/${name}`, key: null, message: `there is no English page of this name in ${k.source}${k.dated ? ` from ${TRANSLATED_FROM} on` : ''}` });
    }
    const locks = {};
    for (const page of pages) {
      const file = translationFile(page.kind, locale, page.name);
      const entry = { app: page.app, locale, kind: page.kind, slug: page.slug, source: page.file, file, words: page.words };
      if (!fs.existsSync(path.join(root, file))) {
        todo.push({ ...entry, reason: 'missing' });
        continue;
      }
      const target = fs.readFileSync(path.join(root, file), 'utf8');
      const lock = (locks[page.kind] ??= readLock(root, page.kind, locale))[page.slug];
      // English changed and nobody translated that yet: the two differ, of course. It is reported as stale; an error
      // here would stop every edit of an English page until all languages have followed.
      const waiting = lock && lock.source !== hash(page.text) && lock.translation === hash(target);
      if (!waiting) {
        const result = compareLong(page.kind, page.text, target, locale);
        for (const level of ['error', 'warning']) for (const message of result[`${level}s`]) problems.push({ level, file, key: null, message });
      }
      if (lock?.source === hash(page.text)) continue;
      const now = partsOf(page.kind, page.text);
      const changed = lock ? [...Object.keys(now).filter((p) => lock.parts?.[p] !== hash(now[p])), ...Object.keys(lock.parts ?? {}).filter((p) => !Object.hasOwn(now, p)).map((p) => `${p} (removed)`)] : [];
      todo.push({ ...entry, reason: 'stale', changed });
    }
  }
  const usesManifest = !apps || apps.includes('website');
  if (usesManifest && fs.existsSync(path.join(root, MANIFEST)) && fs.readFileSync(path.join(root, MANIFEST), 'utf8') !== renderManifest(root)) {
    problems.push({ level: 'error', file: MANIFEST, key: null, message: 'out of date: run node scripts/i18n/long-content.mjs --manifest' });
  }
  return { problems, todo };
}

/** Records the English text each translation belongs to; a page whose English changed and whose translation did not stays stale. */
export function writeLongLocks({ root = REPO, locales = null, apps = null, acceptUnchanged = false } = {}) {
  let written = 0;
  const stillStale = [];
  const pages = sourcePages(root);
  for (const [kind, k] of Object.entries(KINDS)) {
    if (apps && !apps.includes(k.app)) continue;
    for (const locale of localesOf(root, k.base).filter((l) => LOCALES.includes(l) && (!locales || locales.includes(l)))) {
      const old = readLock(root, kind, locale);
      const next = {};
      for (const page of pages.filter((p) => p.kind === kind)) {
        const file = path.join(root, translationFile(kind, locale, page.name));
        if (!fs.existsSync(file)) continue;
        const before = old[page.slug];
        const now = { source: hash(page.text), translation: hash(fs.readFileSync(file, 'utf8')) };
        if (before && before.source !== now.source && before.translation === now.translation && !acceptUnchanged) {
          next[page.slug] = before;
          stillStale.push(`${locale}/${kind}/${page.slug}`);
        } else next[page.slug] = { ...now, parts: Object.fromEntries(Object.entries(partsOf(kind, page.text)).map(([p, t]) => [p, hash(t)])) };
      }
      const at = path.join(root, lockFile(kind, locale));
      if (!Object.keys(next).length) {
        fs.rmSync(at, { force: true });
        continue;
      }
      fs.mkdirSync(path.dirname(at), { recursive: true });
      fs.writeFileSync(at, `${JSON.stringify(next, null, 1)}\n`);
      written++;
    }
  }
  return { written, stillStale };
}

// ---------- the list the site reads ----------

const messagePaths = (value, prefix = '') => Object.entries(value).flatMap(([k, v]) => (v && typeof v === 'object' ? messagePaths(v, `${prefix}${k}.`) : v ? [prefix + k] : []));

/** Which page exists in which language: { kind: { slug: [locale] } }. The middleware and the pages of the site ask it. */
export function translatedPages(root = REPO) {
  const out = {};
  const put = (kind, slug, locales) => { if (locales.length) (out[kind] ??= {})[slug] = locales; };
  // The texts of a record are found by their place ("rows.2.basefyio"). After a row was added or removed the old
  // translation would name the wrong one, so the page is English until it is translated again.
  const usable = (page, file) => {
    if (KINDS[page.kind].format !== 'record') return true;
    try {
      return Object.keys(readJson(file)).sort().join('\n') === Object.keys(JSON.parse(page.text)).sort().join('\n');
    } catch {
      return false;
    }
  };
  for (const page of sourcePages(root)) {
    put(page.kind, page.slug, LOCALES.filter((l) => {
      const file = path.join(root, translationFile(page.kind, l, page.name));
      return fs.existsSync(file) && usable(page, file);
    }));
  }
  const messages = (locale, namespace) => {
    const file = path.join(root, 'apps/website/messages', locale, `${namespace}.json`);
    return fs.existsSync(file) ? messagePaths(readJson(file)) : [];
  };
  for (const { kind, slug, namespace, groups } of CATALOG_PAGES) {
    const mine = (key) => groups.some((g) => !g || key === g || key.startsWith(`${g}.`));
    const all = messages('en', namespace).filter(mine);
    if (all.length) put(kind, slug, LOCALES.filter((l) => { const has = new Set(messages(l, namespace)); return all.every((key) => has.has(key)); }));
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : 1)));
}

export const renderManifest = (root = REPO) => {
  const kinds = Object.entries(translatedPages(root)).map(([kind, pages]) => `  ${JSON.stringify(kind)}: {\n${Object.entries(pages).map(([slug, l]) => `    ${JSON.stringify(slug)}: ${JSON.stringify(l)},\n`).join('')}  },\n`);
  return `// GENERATED by scripts/i18n/long-content.mjs --manifest from the translations that exist. Do not edit.
export const TRANSLATED: Record<string, Record<string, string[]>> = {${kinds.length ? `\n${kinds.join('')}` : ''}};
`;
};

export function writeManifest(root = REPO) {
  fs.writeFileSync(path.join(root, MANIFEST), renderManifest(root));
}

/** The open work of one language cut into batches of about `size` words. A page is never split; records of a kind stay together. */
export function batches(todo, size) {
  const out = [];
  const order = Object.keys(KINDS);
  for (const page of [...todo].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || a.slug.localeCompare(b.slug))) {
    const last = out.at(-1);
    if (last && last.words + page.words <= size) {
      last.pages.push(page);
      last.words += page.words;
    } else out.push({ words: page.words, pages: [page] });
  }
  return out;
}

// ---------- command line ----------

export function main(argv = process.argv.slice(2), { root = REPO, log = console.log, err = console.error } = {}) {
  const value = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : null);
  const locales = value('--locales')?.split(',').filter(Boolean) ?? null;
  for (const l of locales ?? []) if (!LOCALES.includes(l)) return err(`long-content: unknown locale ${l}`), 1;
  if (argv.includes('--source')) {
    const [kind, ...rest] = String(value('--source')).split('/');
    const page = sourcePages(root).find((p) => p.kind === kind && p.slug === rest.join('/'));
    if (!page) return err(`long-content: no page ${value('--source')} that is translated (kinds: ${Object.keys(KINDS).join(', ')})`), 1;
    log(withHeadingIds(page).trimEnd());
    return 0;
  }
  if (argv.includes('--batches')) {
    const { todo } = verifyLong({ root, locales: locales ?? LOCALES });
    const plan = Object.fromEntries((locales ?? LOCALES).map((l) => [l, batches(todo.filter((t) => t.locale === l), Number(value('--batches')) || 6000)]));
    if (argv.includes('--json')) log(JSON.stringify(plan, null, 2));
    else for (const [l, list] of Object.entries(plan)) list.forEach((b, i) => log(`${l} ${String(i + 1).padStart(2)}  ${String(b.words).padStart(5)} words  ${b.pages.map((p) => `${p.kind}/${p.slug}${p.reason === 'stale' ? ' (stale)' : ''}`).join(' ')}`));
    return 0;
  }
  if (argv.includes('--manifest')) {
    if (!argv.includes('--check')) return writeManifest(root), log(`long-content: ${MANIFEST} written`), 0;
    const file = path.join(root, MANIFEST);
    const same = fs.existsSync(file) && fs.readFileSync(file, 'utf8') === renderManifest(root);
    if (!same) err(`long-content: ${MANIFEST} is out of date, run node scripts/i18n/long-content.mjs --manifest`);
    return same ? 0 : 1;
  }
  if (argv.includes('--lock')) {
    const { written, stillStale } = writeLongLocks({ root, locales, acceptUnchanged: argv.includes('--accept-unchanged') });
    for (const s of stillStale) err(`still stale, the English text changed and the translation did not: ${s}`);
    writeManifest(root);
    log(`long-content: ${written} lock file(s) and the manifest written`);
    return 0;
  }
  err('usage: long-content.mjs --source <kind>/<slug> | --batches <words> | --manifest [--check] | --lock   [--locales tr,es] [--json] [--accept-unchanged]');
  return 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main();
