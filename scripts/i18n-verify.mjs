#!/usr/bin/env node
// i18n-verify: checks the translated catalogs against the English ones. Node 20+, no dependencies.
//   apps/{admin-ui,website,platform-api}/messages/<locale>/<namespace>.json, English in messages/en
//   apps/{admin-ui,website,platform-api}/messages/source-only.json, namespaces that are never translated (optional)
//   apps/{admin-ui,website,platform-api}/messages-notes/<namespace>.json, notes for translators (optional)
//   node scripts/i18n-verify.mjs [--locales tr,es] [--app website] [--structure-only] [--json]
//   node scripts/i18n-verify.mjs --missing [--json] [--locales tr]   keys to translate (missing or stale)
//   node scripts/i18n-verify.mjs --lock [--accept-unchanged]         record what was translated from what
//   --only catalogs | --only content                                 one half: the messages, or the long texts
// The long texts (documentation, changelog entries, blog posts, SEO records) are compared by i18n/long-content.mjs.
// See docs/ops/i18n-guards.md.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { longestReading, parseIcu, visibleText } from './i18n/icu.mjs';
import { verifyLong, writeLongLocks, writeManifest, MANIFEST } from './i18n/long-content.mjs';
import { SOURCE_ONLY_FILE, sourceOnlyFiles } from './i18n/source-only.mjs';
import { checkTerms, checkWording, hash } from './i18n/wording.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const REGISTRY = readJson(path.join(REPO, 'packages/i18n/data/locales.json'));
const APPS = ['admin-ui', 'website', 'platform-api'];
const SOURCE = 'en';
const PSEUDO = REGISTRY.pseudo.code;
const LOCALES = [...REGISTRY.locales.map((l) => l.code), PSEUDO];

// ---------- catalogs ----------

/** Nested messages as { 'a.b': text }. Problems are pushed as strings. */
export function flatten(value, problems = [], prefix = '', out = {}) {
  for (const [k, v] of Object.entries(value)) {
    const key = prefix + k;
    if (k.includes('.')) problems.push(`${key}: a key cannot contain "."`);
    if (typeof v === 'string') out[key] = v;
    else if (v && typeof v === 'object' && !Array.isArray(v)) flatten(v, problems, `${key}.`, out);
    else problems.push(`${key}: must be a string or an object`);
  }
  return out;
}

// ---------- notes ----------
// apps/<app>/messages-notes/<namespace>.json: { "key.path": "one line for the translator" }. The path is a
// message or a group of messages, inside the namespace.

/** The keys of a flat catalog and every group above them. */
function paths(flat) {
  return new Set(Object.keys(flat).flatMap((key) => key.split('.').map((_, i, parts) => parts.slice(0, i + 1).join('.'))));
}

/** The notes of one app by namespace. A note that points at nothing is reported. */
function readNotes(app, root, english, problems) {
  const dir = path.join(root, 'apps', app, 'messages-notes');
  const notes = {};
  for (const name of fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => n.endsWith('.json')).sort() : []) {
    const report = (key, message) => problems.push({ level: 'error', file: `apps/${app}/messages-notes/${name}`, key, message });
    if (!english[name]) {
      report(null, 'there is no English catalog of this name');
      continue;
    }
    let value;
    try {
      value = readJson(path.join(dir, name));
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('the notes file must be an object');
    } catch (e) {
      report(null, e.message);
      continue;
    }
    const known = paths(english[name]);
    for (const [key, note] of Object.entries(value)) {
      if (typeof note !== 'string' || !note.trim()) report(key, 'a note is one line of text');
      else if (!known.has(key)) report(key, 'no message or group of this name in the English catalog');
    }
    notes[name] = value;
  }
  return notes;
}

/** The notes that concern these keys: their own and those of the groups they are in. */
function notesFor(notes, keys) {
  const wanted = paths(Object.fromEntries(keys.map((k) => [k.key, ''])));
  return Object.fromEntries(Object.entries(notes).filter(([path]) => wanted.has(path)));
}

// ---------- structure ----------

/** Per branch path ('' is the whole message): the arguments and tags used there. */
function signature(ast) {
  const branches = new Map();
  const counts = {};
  const walk = (nodes, paths) => {
    for (const n of nodes) {
      if (n.type === 'text' || n.type === 'pound') continue;
      const id = n.type === 'tag' ? `<${n.name}>` : n.type === 'arg' ? `{${[n.name, n.format, n.style].filter(Boolean).join(', ')}}` : `{${n.name}, ${n.type}${n.offset ? ` offset:${n.offset}` : ''}}`;
      if (n.type === 'tag') counts[id] = (counts[id] ?? 0) + 1;
      for (const p of paths) branches.get(p).add(id);
      if (n.type === 'tag') walk(n.children, paths);
      if (!n.options) continue;
      for (const [key, body] of Object.entries(n.options)) {
        // Plural categories differ per language, so only "other" and exact values are compared one to one.
        const comparable = n.type === 'select' || key === 'other' || key.startsWith('=');
        const p = `${paths.at(-1)}${id}[${key}]`;
        if (comparable && !branches.has(p)) branches.set(p, new Set());
        walk(body, comparable ? [...paths, p] : paths);
      }
    }
  };
  branches.set('', new Set());
  walk(ast, ['']);
  return { branches, counts, branching: branches.size > 1 };
}

function pluralNodes(ast) {
  return ast.flatMap((n) => {
    if (n.type === 'tag') return pluralNodes(n.children);
    if (!n.options) return [];
    return [...(n.type === 'select' ? [] : [n]), ...Object.values(n.options).flatMap(pluralNodes)];
  });
}

const listed = (set) => [...set].sort().join(' ') || 'none';

/** Structural differences between an English message and its translation: { errors, warnings }. */
export function compareMessages(source, target, locale) {
  const errors = [];
  const warnings = [];
  let a;
  let b;
  try {
    a = parseIcu(source);
  } catch {
    return { errors, warnings }; // reported once, on the English catalog
  }
  try {
    b = parseIcu(target);
  } catch (e) {
    return { errors: [`invalid ICU message: ${e.message}`], warnings };
  }
  const sa = signature(a);
  const sb = signature(b);
  for (const [p, want] of sa.branches) {
    const got = sb.branches.get(p);
    const where = p ? ` in ${p}` : '';
    if (!got) {
      errors.push(`branch missing: ${p}`);
      continue;
    }
    const lost = [...want].filter((x) => !got.has(x));
    const extra = [...got].filter((x) => !want.has(x));
    if (lost.length || extra.length) {
      const quote = lost.some((x) => x.startsWith('{')) && /'[{<]/.test(target) ? "; an apostrophe before { or < starts quoted text, write '' or ’" : '';
      errors.push(`arguments or tags differ${where}: expected ${listed(want)}, found ${listed(got)}${quote}`);
      break; // the inner branches repeat the same difference
    }
  }
  for (const p of sb.branches.keys()) if (!sa.branches.has(p)) errors.push(`unknown branch: ${p}`);
  if (!sa.branching && !sb.branching) {
    for (const [tag, n] of Object.entries(sa.counts)) if (sb.counts[tag] && sb.counts[tag] !== n) errors.push(`${tag} used ${sb.counts[tag]} times, expected ${n}`);
  }

  for (const n of pluralNodes(b)) {
    const rules = new Intl.PluralRules(locale, { type: n.type === 'selectordinal' ? 'ordinal' : 'cardinal' });
    const known = rules.resolvedOptions().pluralCategories;
    const everyday = new Set(Array.from({ length: 201 }, (_, i) => rules.select(i)));
    const has = Object.keys(n.options).filter((k) => !k.startsWith('='));
    // English "one" stands for exactly 1 in most messages; a language without it needs only "other".
    for (const c of known) {
      if (has.includes(c)) continue;
      (everyday.has(c) ? errors : warnings).push(`{${n.name}, ${n.type}} has no "${c}" branch, which ${locale} uses${everyday.has(c) ? '' : ' for large or fractional numbers'}`);
    }
    for (const c of has) if (!known.includes(c)) warnings.push(`{${n.name}, ${n.type}}: "${c}" is never used in ${locale}`);
  }
  return { errors, warnings };
}

// ---------- apostrophes ----------

/**
 * In ICU an apostrophe next to a brace quotes it: '{name}' prints "{name}", not the value. A single one
 * directly before "{" or directly after "}" is an error; '' prints an apostrophe. One that a letter
 * follows after "}" is a suffix or a possessive ({name}'nin, {team}'s) and prints as written.
 */
export function quoteTraps(message) {
  const traps = [];
  for (const m of message.matchAll(/'+/g)) {
    if (m[0].length % 2 === 0) continue;
    const next = message[m.index + m[0].length] ?? '';
    if (next === '{' || (message[m.index - 1] === '}' && !/\p{L}/u.test(next))) {
      traps.push(`a single apostrophe next to a brace starts ICU quoting; write '' or ’: ${message.slice(Math.max(0, m.index - 12), m.index + 13)}`);
    }
  }
  return traps;
}

// ---------- glossary and length ----------

export { checkTerms, checkWording, hash };

const DENSE = new Set(['zh-Hans', 'ja', 'ko']);

export function checkLength(source, target, locale) {
  const a = longestReading(parseIcu(source));
  const b = longestReading(parseIcu(target));
  const max = a <= 10 ? 3 : a <= 30 ? 2 : 1.7;
  const min = DENSE.has(locale) ? 0.15 : 0.4;
  const ratio = b / Math.max(a, 1);
  if (ratio > max) return [`${ratio.toFixed(1)} times as long as the English text`];
  if (a > 10 && ratio < min) return [`only ${Math.round(ratio * 100)}% as long as the English text`];
  return [];
}

// ---------- run ----------

/** Compares one app. Returns { problems: [{ level, file, key, message }], todo: [{ app, locale, namespace, keys }] }. */
export function verifyApp(app, { root = REPO, locales = null } = {}) {
  const dir = path.join(root, 'apps', app, 'messages');
  const problems = [];
  const todo = [];
  const report = (level, file, key, message) => problems.push({ level, file: `apps/${app}/messages/${file}`, key, message });
  const load = (file) => {
    if (!fs.existsSync(path.join(dir, file))) return null;
    try {
      const value = readJson(path.join(dir, file));
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('the catalog must be an object');
      const bad = [];
      const flat = flatten(value, bad);
      for (const b of bad) report('error', file, null, b);
      return flat;
    } catch (e) {
      report('error', file, null, e.message);
      return {};
    }
  };
  const jsonIn = (sub) => (fs.existsSync(path.join(dir, sub)) ? fs.readdirSync(path.join(dir, sub)).filter((n) => n.endsWith('.json')).sort() : []);

  const names = jsonIn(SOURCE);
  const present = fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => e.name) : [];
  for (const l of present) if (!LOCALES.includes(l)) report('error', l, null, 'not a locale of packages/i18n');
  if (!names.length) {
    readNotes(app, root, {}, problems);
    for (const l of present) if (l !== SOURCE && LOCALES.includes(l) && jsonIn(l).length) report('error', l, null, 'there is no English catalog');
    return { problems, todo };
  }

  const english = Object.fromEntries(names.map((n) => [n, load(`${SOURCE}/${n}`)]));
  for (const [name, flat] of Object.entries(english)) {
    for (const [key, text] of Object.entries(flat)) {
      const file = `${SOURCE}/${name}`;
      if (!text.trim()) report('error', file, key, 'empty value');
      for (const m of quoteTraps(text)) report('error', file, key, m);
      try {
        for (const m of checkWording(visibleText(parseIcu(text)))) report('error', file, key, m);
      } catch (e) {
        report('error', file, key, `invalid ICU message: ${e.message}`);
      }
    }
  }

  const notes = readNotes(app, root, english, problems);
  let sourceOnly = [];
  try {
    sourceOnly = sourceOnlyFiles(dir);
    for (const name of sourceOnly) if (!english[name]) report('error', SOURCE_ONLY_FILE, null, `there is no English catalog ${name}`);
  } catch (e) {
    report('error', SOURCE_ONLY_FILE, null, e.message);
  }
  const translatable = names.filter((n) => !sourceOnly.includes(n));

  const wanted = (locales ?? present).filter((l) => l !== SOURCE && LOCALES.includes(l));
  for (const locale of wanted) {
    for (const name of jsonIn(locale)) {
      if (!english[name]) report('error', `${locale}/${name}`, null, 'there is no English catalog of this name');
      else if (sourceOnly.includes(name)) report('error', `${locale}/${name}`, null, `this namespace is not translated (${SOURCE_ONLY_FILE})`);
    }
    for (const name of translatable) {
      const file = `${locale}/${name}`;
      const source = english[name];
      const target = load(file) ?? {};
      const lock = locale === PSEUDO ? null : (readLock(dir, locale, name) ?? {});
      const keys = [];
      for (const key of Object.keys(target)) if (!Object.hasOwn(source, key)) report('error', file, key, 'not in the English catalog');
      for (const [key, text] of Object.entries(source)) {
        if (!Object.hasOwn(target, key)) {
          keys.push({ key, reason: 'missing', source: text });
          continue;
        }
        const value = target[key];
        if (!value.trim()) {
          if (text.trim()) report('error', file, key, 'empty value');
          continue;
        }
        if (lock && lock[key]?.[0] !== hash(text)) keys.push({ key, reason: 'stale', source: text, current: value });
        const cmp = compareMessages(text, value, locale);
        for (const m of [...cmp.errors, ...quoteTraps(value)]) report('error', file, key, m);
        for (const m of cmp.warnings) report('warning', file, key, m);
        if (locale === PSEUDO) continue;
        let from;
        let to;
        try {
          from = visibleText(parseIcu(text));
          to = visibleText(parseIcu(value));
        } catch {
          continue; // reported above
        }
        const terms = checkTerms(from, to);
        for (const m of [...checkWording(to), ...terms.errors]) report('error', file, key, m);
        for (const m of [...terms.warnings, ...checkLength(text, value, locale)]) report('warning', file, key, m);
      }
      if (keys.length) {
        const about = notesFor(notes[name] ?? {}, keys);
        todo.push({ app, locale, namespace: name.replace(/\.json$/, ''), keys, ...(Object.keys(about).length ? { notes: about } : {}) });
      }
    }
  }
  return { problems, todo };
}

// ---------- lock ----------
// messages/.lock/<locale>/<namespace>.json: { key: [hash of the English text, hash of the translation] },
// written after translating. One file per catalog, so branches that translate different areas do not conflict.

const lockFile = (dir, locale, name) => path.join(dir, '.lock', locale, name);
const readLock = (dir, locale, name) => (fs.existsSync(lockFile(dir, locale, name)) ? readJson(lockFile(dir, locale, name)) : null);

/**
 * Records the English text each translation belongs to. A key whose English changed but whose translation did
 * not stays stale; `acceptUnchanged` confirms those too (the old translation still says the same).
 */
export function writeLocks(app, { root = REPO, locales = null, acceptUnchanged = false } = {}) {
  const dir = path.join(root, 'apps', app, 'messages');
  if (!fs.existsSync(path.join(dir, SOURCE))) return { written: 0, stillStale: [] };
  let written = 0;
  const stillStale = [];
  const present = fs.readdirSync(dir).filter((l) => l !== SOURCE && l !== PSEUDO && LOCALES.includes(l));
  const sourceOnly = sourceOnlyFiles(dir);
  for (const locale of present.filter((l) => !locales || locales.includes(l))) {
    for (const name of fs.readdirSync(path.join(dir, locale)).filter((n) => n.endsWith('.json') && !sourceOnly.includes(n) && fs.existsSync(path.join(dir, SOURCE, n)))) {
      const source = flatten(readJson(path.join(dir, SOURCE, name)));
      const target = flatten(readJson(path.join(dir, locale, name)));
      const old = readLock(dir, locale, name) ?? {};
      const next = {};
      for (const key of Object.keys(source).filter((k) => Object.hasOwn(target, k)).sort()) {
        const now = [hash(source[key]), hash(target[key])];
        const before = old[key];
        const untouched = before && before[0] !== now[0] && before[1] === now[1];
        next[key] = untouched && !acceptUnchanged ? before : now;
        if (untouched && !acceptUnchanged) stillStale.push(`${app}/${locale}/${name.replace(/\.json$/, '')}: ${key}`);
      }
      fs.mkdirSync(path.dirname(lockFile(dir, locale, name)), { recursive: true });
      fs.writeFileSync(lockFile(dir, locale, name), `${JSON.stringify(next, null, 2)}\n`);
      written++;
    }
  }
  return { written, stillStale };
}

// ---------- CLI ----------

function parseArgs(argv) {
  const args = { json: false, missing: false, lock: false, acceptUnchanged: false, structureOnly: false, locales: null, app: null, only: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') args.json = true;
    else if (a === '--missing') args.missing = true;
    else if (a === '--lock') args.lock = true;
    else if (a === '--accept-unchanged') args.acceptUnchanged = true;
    else if (a === '--structure-only') args.structureOnly = true;
    else if (a === '--app') args.app = argv[++i];
    else if (a === '--only') args.only = argv[++i];
    else if (a === '--locales') args.locales = String(argv[++i] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    else throw new Error(`unknown argument: ${a}`);
  }
  if (args.app !== null && !APPS.includes(args.app)) throw new Error(`unknown app: ${args.app} (known: ${APPS.join(', ')})`);
  if (args.only !== null && !['catalogs', 'content'].includes(args.only)) throw new Error('--only takes catalogs or content');
  if (args.locales && !args.locales.length) throw new Error('--locales needs a value');
  for (const l of args.locales ?? []) if (!LOCALES.includes(l)) throw new Error(`unknown locale: ${l}`);
  return args;
}

export function main(argv = process.argv.slice(2), { root = REPO, log = console.log, err = console.error } = {}) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (e) {
    err(`i18n-verify: ${e.message}`);
    return 1;
  }
  const apps = args.app ? [args.app] : APPS;
  const catalogs = args.only !== 'content';
  const content = args.only !== 'catalogs';

  if (args.lock) {
    let files = 0;
    for (const app of catalogs ? apps : []) {
      const { written, stillStale } = writeLocks(app, { root, locales: args.locales, acceptUnchanged: args.acceptUnchanged });
      files += written;
      for (const s of stillStale) err(`still stale, the English text changed and the translation did not: ${s}`);
    }
    if (content) {
      const { written, stillStale } = writeLongLocks({ root, locales: args.locales, apps, acceptUnchanged: args.acceptUnchanged });
      files += written;
      for (const s of stillStale) err(`still stale, the English text changed and the translation did not: ${s}`);
    }
    // Both halves decide which pages are offered in a language: the legal pages are catalogs.
    if (fs.existsSync(path.join(root, MANIFEST))) writeManifest(root);
    log(`i18n-verify: ${files} lock file(s) written`);
    return 0;
  }

  const results = catalogs ? apps.map((app) => verifyApp(app, { root, locales: args.locales })) : [];
  const long = content ? verifyLong({ root, locales: args.locales, apps }) : { problems: [], todo: [] };
  const problems = [...results.flatMap((r) => r.problems), ...long.problems];
  const todo = results.flatMap((r) => r.todo);

  if (args.missing) {
    if (args.json) log(JSON.stringify({ todo, content: long.todo }, null, 2));
    else if (!todo.length && !long.todo.length) log('i18n-verify: nothing to translate');
    else {
      for (const t of todo) for (const k of t.keys) log(`${t.app}/${t.locale}/${t.namespace}  ${k.reason.padEnd(7)}  ${k.key}`);
      for (const t of long.todo) log(`${t.file}  ${t.reason.padEnd(7)}  ${t.words} words${t.changed?.length ? `  changed: ${t.changed.join(', ')}` : ''}`);
    }
    return 0;
  }

  const errors = problems.filter((p) => p.level === 'error');
  const warnings = problems.filter((p) => p.level === 'warning');
  const ok = !errors.length && (args.structureOnly || (!todo.length && !long.todo.length));
  if (args.json) {
    log(JSON.stringify({ ok, errors, warnings, todo, content: long.todo }, null, 2));
    return ok ? 0 : 1;
  }
  const line = (p) => `  ${p.file}${p.key ? `  ${p.key}` : ''}  ${p.message}`;
  if (warnings.length) {
    log(`warnings (${warnings.length}):`);
    for (const p of warnings) log(line(p));
  }
  if (errors.length) {
    err(`errors (${errors.length}):`);
    for (const p of errors) err(line(p));
  }
  for (const t of todo) {
    const n = (reason) => t.keys.filter((k) => k.reason === reason).length;
    (args.structureOnly ? log : err)(`  ${t.app}/${t.locale}/${t.namespace}: ${n('missing')} missing, ${n('stale')} stale (list them with --missing)`);
  }
  const kinds = new Map();
  for (const t of long.todo) {
    const at = `${t.app}/${t.locale}/${t.kind}`;
    if (!kinds.has(at)) kinds.set(at, { missing: 0, stale: 0 });
    kinds.get(at)[t.reason]++;
  }
  for (const [at, n] of kinds) (args.structureOnly ? log : err)(`  ${at} (long content): ${n.missing} missing, ${n.stale} stale (list them with --missing)`);
  if (ok) log('i18n-verify: ok');
  return ok ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
