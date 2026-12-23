#!/usr/bin/env node
// i18n-lint: counts hardcoded user-visible English text in the dashboard and the website.
// Node 20+. It needs the `typescript` package of apps/admin-ui or apps/website (npm ci there first):
// JSX text cannot be told from generics and comparisons reliably without a parser.
//   node scripts/i18n-lint.mjs [--strict] [--json] [--files] [--list] [--bucket <name>] [--path <glob>]
//   node scripts/i18n-lint.mjs --update-baseline [--force-raise <bucket>]...
// A ratchet against scripts/i18n-lint.baseline.json: in the buckets listed in ARMED in
// scripts/i18n-lint.config.mjs (all of them with --strict) the numbers only go down; the others only
// warn. STRICT_PATHS in the same file have zero tolerance. See docs/ops/i18n-guards.md.

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import * as defaultConfig from './i18n-lint.config.mjs';
import { globToRegExp } from './design-lint.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');

export const KINDS = ['jsx-text', 'jsx-expression', 'attribute', 'toast', 'setter', 'field'];

let tsModule;
function loadTypescript() {
  if (tsModule) return tsModule;
  for (const app of ['apps/admin-ui', 'apps/website', 'apps/platform-api']) {
    try {
      tsModule = createRequire(path.join(REPO, app, 'package.json'))('typescript');
      return tsModule;
    } catch {
      /* not installed there, try the next app */
    }
  }
  throw new Error('typescript not found; run "npm ci" in apps/admin-ui first');
}

const GLOSSARY = JSON.parse(fs.readFileSync(path.join(REPO, 'packages/i18n/glossary.json'), 'utf8'));
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const neutralRe = (config) =>
  new RegExp(`(?<![\\p{L}\\p{N}_])(?:${[...GLOSSARY.neverTranslate.error, ...config.NEUTRAL_WORDS].map(escapeRe).join('|')})(?![\\p{L}\\p{N}_])`, 'gu');

// ---------- what counts as text ----------

const ENTITIES = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', mdash: '—', ndash: '–', hellip: '…', middot: '·', rarr: '→', larr: '←', copy: '©', times: '×' };
const decode = (s) => s.replace(/&(?:#x[\da-f]+|#\d+|([a-z]+));/gi, (m, name) => (name ? (ENTITIES[name.toLowerCase()] ?? ' ') : ' '));

const TAILWIND = /^(?:[a-z-]+:)*-?(?:text|bg|border|ring|fill|stroke|from|to|via|divide|outline|shadow|rounded|font|leading|tracking|flex|grid|gap|items|justify|self|space|size|min|max|w|h|p[xytrbl]?|m[xytrbl]?|inset|top|left|right|bottom|z|opacity|animate|transition|duration|col|row|overflow|whitespace|break|decoration|underline-offset|object|cursor|pointer-events|sr)-[\w/.%[\]()-]+$/;
const CODE_LIKE = [
  /=>|\(\)|\);|\$\{|::|&&|\|\||<\/|\/>/,
  /^\s*(?:SELECT|INSERT INTO|UPDATE|DELETE FROM|CREATE|ALTER|DROP|WITH|GRANT|REVOKE|TRUNCATE|EXPLAIN)\s+[\s\S]*(?:\b(?:FROM|SET|TABLE|INTO|INDEX|POLICY|ON|AS|EXTENSION|FUNCTION|VIEW|SCHEMA|ROLE)\b|;)/,
  /^\s*(?:npm|npx|pnpm|yarn|curl|git|docker|psql|deno|node|basefyio)\s+(?:-{1,2}\w|[a-z:]+\b)(?!.*[.!?]$)[^A-Z]*$/,
  /^\s*[{[][\s\S]*[}\]]\s*$/,
  /^\s*(?:const|let|import|export|await)\s/,
  /^(?:GET|POST|PUT|PATCH|DELETE)\s+\/\S*$/,
  /^\w+(?:\.\w+)+\(.*\)$/,
  /^<[\w-]+>$/,
  /^(?:FOR EACH ROW|WITH CHECK|USING)$/,
  /^(?:eyJ|sk-|SG\.|AKIA|[A-Z]{2}\d{5})\S*$/, // sample keys and tax numbers
];

/**
 * True for a string a reader sees as language. `loose` contexts (JSX text and expressions) accept a
 * lone lower-case word; object fields and attributes do not, since there it is nearly always an id.
 */
export function isUserText(raw, { loose = false, config = defaultConfig } = {}) {
  const s = decode(raw).replace(/\s+/g, ' ').trim();
  if (!/\p{L}{2}/u.test(s)) return false;
  if (CODE_LIKE.some((re) => re.test(s))) return false;
  if (!s.includes(' ')) {
    if (/^[a-z][a-z\d+.-]*:/i.test(s) && !/:$/.test(s)) return false; // https:…, mailto:…, key:value
    if (/^[/#.@~?&]|^--/.test(s) || s.includes('@') || s.includes('_')) return false; // paths, handles, e-mail, snake_case
    if (/^[\w-]+(?:\.[\w*-]+)+(?:[/:].*)?$/.test(s)) return false; // host names, file names, a.b.c
    if (/\w[/=]\w*[/=]?/.test(s) && !/^[A-Z]/.test(s)) return false; // a/b, k=v
    if (/^[a-z]+(?:[A-Z][a-z\d]*)+$/.test(s)) return false; // camelCase
    if (!loose && /^[a-z\d][a-z\d-]*$/.test(s)) return false; // an id or a slug
  }
  if (s.split(' ').every((w) => TAILWIND.test(w) || /^(?:flex|grid|block|inline|hidden|truncate|relative|absolute|uppercase|italic|underline)$/.test(w))) return false;
  // Nothing but names, units and placeholders is left: the string is the same in every language.
  return /\p{L}{2}/u.test(s.replace(neutralRe(config), ' '));
}

// ---------- scanning ----------

const matches = (file, globs) => globs.some((g) => globToRegExp(g).test(file));

export function bucketOf(file, config = defaultConfig) {
  if (matches(file, config.EXCLUDE)) return null;
  for (const [bucket, globs] of Object.entries(config.BUCKETS)) if (matches(file, globs)) return bucket;
  return null;
}

/** Name → initializer of every `const name = …`. A name declared more than once in the file is left out. */
function constInitializers(ts, sf) {
  const values = new Map();
  const declared = new Set();
  const visit = (node) => {
    if ((ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isBindingElement(node)) && ts.isIdentifier(node.name)) {
      const name = node.name.text;
      let value = ts.isVariableDeclaration(node) && node.parent.flags & ts.NodeFlags.Const ? node.initializer : undefined;
      while (value && (ts.isAsExpression(value) || ts.isSatisfiesExpression(value))) value = value.expression;
      if (declared.has(name)) values.delete(name);
      else if (value) values.set(name, value);
      declared.add(name);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return values;
}

/** Scans one file. Returns [{ kind, file, line, text }]; kind 'disable-reason' marks a malformed opt-out. */
export function scanText(file, source, config = defaultConfig) {
  if (!config.EXTENSIONS.includes(path.extname(file)) || config.TEST_FILE.test(file) || !bucketOf(file, config)) return [];
  const ts = loadTypescript();
  const K = ts.SyntaxKind;
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, /x$/.test(file) || file.endsWith('.js') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const lineOf = (pos) => sf.getLineAndCharacterOfPosition(pos).line + 1;
  const found = [];
  const seen = new Set();
  const extraFields = Object.entries(config.EXTRA_TEXT_FIELDS ?? {}).flatMap(([glob, names]) => (matches(file, [glob]) ? names : []));
  const textFields = [...config.TEXT_FIELDS, ...extraFields];
  const literalRanges = [];

  // `const t = useTranslations('x')`, `const tErrors = await getTranslations('errors')`.
  const translators = new Set(['t']);
  for (const m of source.matchAll(/\bconst\s+(\w+)\s*=\s*(?:await\s+)?(?:useTranslations|getTranslations)\b/g)) translators.add(m[1]);

  const add = (kind, node, text, loose) => {
    const start = node.kind === K.JsxText ? node.pos + (/^\s*/.exec(node.text)?.[0].length ?? 0) : node.getStart(sf);
    if (seen.has(start) || !isUserText(text, { loose, config })) return;
    seen.add(start);
    found.push({ kind, file, line: lineOf(start), text: decode(text).replace(/\s+/g, ' ').trim().slice(0, 160) });
  };

  // `const LABEL = 'Some text'` shown further down: in RESOLVE_CONSTS files a name stands for its value.
  const consts = matches(file, config.RESOLVE_CONSTS ?? []) ? constInitializers(ts, sf) : new Map();
  const following = new Set();
  /** The initializer of a constant, or the values of a constant table for `TABLE[key]` and `TABLE.key`. */
  const constValues = (node) => {
    if (ts.isIdentifier(node)) return consts.has(node.text) ? [consts.get(node.text)] : [];
    const table = ts.isIdentifier(node.expression) && consts.get(node.expression.text);
    if (!table || !ts.isObjectLiteralExpression(table)) return [];
    const key = ts.isPropertyAccessExpression(node) ? node.name.text : ts.isStringLiteralLike(node.argumentExpression) ? node.argumentExpression.text : null;
    return table.properties.filter((p) => ts.isPropertyAssignment(p) && (key === null || fieldName(p.name) === key)).map((p) => p.initializer);
  };

  /** The literals an expression can evaluate to. Conditions, call arguments and lookups are not results. */
  const results = (node, visit) => {
    if (!node) return;
    switch (node.kind) {
      case K.Identifier:
      case K.PropertyAccessExpression:
      case K.ElementAccessExpression:
        for (const value of constValues(node)) {
          if (following.has(value)) continue; // const a = b; const b = a;
          following.add(value);
          results(value, visit);
          following.delete(value);
        }
        break;
      case K.StringLiteral:
      case K.NoSubstitutionTemplateLiteral:
        visit(node, node.text);
        break;
      case K.TemplateExpression:
        visit(node, node.head.text + node.templateSpans.map((s) => `0${s.literal.text}`).join(''));
        break;
      case K.ParenthesizedExpression:
      case K.AsExpression:
      case K.SatisfiesExpression:
      case K.NonNullExpression:
        results(node.expression, visit);
        break;
      case K.ConditionalExpression:
        results(node.whenTrue, visit);
        results(node.whenFalse, visit);
        break;
      case K.BinaryExpression: {
        const op = node.operatorToken.kind;
        if (op === K.BarBarToken || op === K.QuestionQuestionToken || op === K.PlusToken) results(node.left, visit);
        if (op === K.BarBarToken || op === K.QuestionQuestionToken || op === K.PlusToken || op === K.AmpersandAmpersandToken) results(node.right, visit);
        break;
      }
      default:
    }
  };

  const rootName = (expr) => {
    let e = expr;
    while (ts.isPropertyAccessExpression(e)) e = e.expression;
    return ts.isIdentifier(e) ? e.text : null;
  };
  // t(...) and t.rich(...), but not t.columns.map(...), where `t` is some table.
  const isTranslation = (callee) =>
    ts.isPropertyAccessExpression(callee)
      ? ts.isIdentifier(callee.expression) && translators.has(callee.expression.text) && ['rich', 'markup', 'raw'].includes(callee.name.text)
      : ts.isIdentifier(callee) && translators.has(callee.text);
  const calleeName = (callee) => (ts.isPropertyAccessExpression(callee) ? callee.name.text : ts.isIdentifier(callee) ? callee.text : '');
  const fieldName = (name) => (ts.isIdentifier(name) || ts.isStringLiteral(name) ? name.text : null);

  const visit = (node, inCode) => {
    if (ts.isTypeNode(node) || ts.isImportDeclaration(node)) return;
    if (ts.isStringLiteralLike(node) || node.kind === K.JsxText || node.kind === K.TemplateExpression) literalRanges.push([node.getStart(sf), node.end]);
    let code = inCode;
    if (ts.isCallExpression(node)) {
      if (isTranslation(node.expression)) return;
      if (rootName(node.expression) === 'toast' && node.arguments.length) results(node.arguments[0], (n, text) => add('toast', n, text, true));
      // Not loose: form.setError('email', …) names a field.
      else if (config.TEXT_SETTERS.test(calleeName(node.expression))) results(node.arguments[0], (n, text) => add('setter', n, text, false));
    } else if (ts.isJsxElement(node)) {
      code = inCode || config.CODE_ELEMENTS.test(node.openingElement.tagName.getText(sf));
    } else if (ts.isJsxText(node)) {
      if (!inCode) add('jsx-text', node, node.text, true);
    } else if (ts.isJsxExpression(node) && node.expression && !ts.isJsxAttribute(node.parent)) {
      if (!inCode) results(node.expression, (n, text) => add('jsx-expression', n, text, true));
    } else if (ts.isJsxAttribute(node) && node.initializer) {
      const name = node.name.getText(sf);
      if (textFields.includes(name) || config.TEXT_ATTRIBUTES.includes(name)) {
        const value = ts.isJsxExpression(node.initializer) ? node.initializer.expression : node.initializer;
        results(value, (n, text) => add('attribute', n, text, false));
      }
    } else if (ts.isPropertyAssignment(node)) {
      const name = fieldName(node.name);
      if (name && textFields.includes(name)) results(node.initializer, (n, text) => add('field', n, text, false));
    }
    ts.forEachChild(node, (c) => visit(c, code));
  };
  visit(sf, false);

  return applyOptOuts(file, source, found, literalRanges);
}

/** Opt-out comments. A directive inside a string or in JSX text is not a comment and does nothing. */
function applyOptOuts(file, source, found, literalRanges) {
  const off = new Set();
  const malformed = [];
  let wholeFile = false;
  for (const m of source.matchAll(/(?:\/\/|\/\*)[ \t]*i18n-lint-disable-(line|next-line|file)\b([^\n]*)/g)) {
    if (literalRanges.some(([a, b]) => m.index >= a && m.index < b)) continue;
    const line = source.slice(0, m.index).split('\n').length;
    const reason = /^\s+--\s+(.+)$/.exec(m[2].replace(/\*\/.*$/, ''));
    if (!reason || !/[A-Za-z0-9]/.test(reason[1])) {
      malformed.push({ kind: 'disable-reason', file, line, text: `i18n-lint-disable-${m[1]} needs "-- <reason>"` });
    } else if (m[1] === 'file') wholeFile = true;
    else off.add(m[1] === 'line' ? line : line + 1);
  }
  const kept = wholeFile ? [] : found.filter((v) => !off.has(v.line));
  return [...kept, ...malformed].sort((a, b) => a.line - b.line);
}

// ---------- tree walk ----------

export function scanTree({ root = REPO, config = defaultConfig, pathGlob = null } = {}) {
  const only = pathGlob ? globToRegExp(pathGlob) : null;
  const files = [];
  const walk = (rel) => {
    const abs = path.join(root, rel);
    if (!fs.existsSync(abs)) return;
    for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
      const r = `${rel}/${e.name}`;
      if (e.isDirectory()) {
        if (!config.SKIP_DIRS.includes(e.name)) walk(r);
      } else if (!only || only.test(r)) files.push(r);
    }
  };
  for (const r of config.ROOTS) walk(r);
  return files.sort().flatMap((f) => scanText(f, fs.readFileSync(path.join(root, f), 'utf8'), config));
}

// ---------- ratchet ----------

export const isStrict = (file, config = defaultConfig) => matches(file, config.STRICT_PATHS);

/** Strict-path hits and malformed opt-outs: these fail without a baseline. */
export function strictViolations(violations, config = defaultConfig) {
  return violations.filter((v) => v.kind === 'disable-reason' || isStrict(v.file, config));
}

/** { file: count } for everything that counts against the baseline, sorted by path. */
export function countFiles(violations, config = defaultConfig) {
  const files = {};
  for (const v of violations) {
    if (v.kind === 'disable-reason' || isStrict(v.file, config)) continue;
    files[v.file] = (files[v.file] ?? 0) + 1;
  }
  return Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1)));
}

export function bucketTotals(files, config = defaultConfig) {
  const totals = Object.fromEntries(Object.keys(config.BUCKETS).map((b) => [b, 0]));
  for (const [file, n] of Object.entries(files)) {
    const bucket = bucketOf(file, config);
    if (bucket) totals[bucket] += n;
  }
  return totals;
}

/**
 * `raised`: buckets whose total went up. `changed`: files whose count differs from the baseline in
 * either direction. Moving text between files of one bucket raises nothing but still needs a new baseline.
 */
export function compareToBaseline(files, baseline, config = defaultConfig) {
  const before = baseline?.files ?? {};
  const now = bucketTotals(files, config);
  const then = bucketTotals(before, config);
  const rows = Object.keys(now).map((bucket) => ({ bucket, count: now[bucket], baseline: then[bucket], delta: now[bucket] - then[bucket] }));
  const changed = [...new Set([...Object.keys(before), ...Object.keys(files)])]
    .sort()
    .map((file) => ({ file, bucket: bucketOf(file, config), count: files[file] ?? 0, baseline: before[file] ?? 0 }))
    .filter((r) => r.count !== r.baseline);
  return { rows, raised: rows.filter((r) => r.delta > 0), changed };
}

/** The buckets whose ratchet fails the run: ARMED, or every bucket with `strict`. */
export function armedBuckets(config = defaultConfig, strict = false) {
  const unknown = config.ARMED.filter((b) => !config.BUCKETS[b]);
  if (unknown.length) throw new Error(`unknown bucket in ARMED: ${unknown.join(', ')}`);
  return new Set(strict ? Object.keys(config.BUCKETS) : config.ARMED);
}

/** The next baseline, or a refusal: an armed bucket total never rises unless it is in `forceRaise`. */
export function nextBaseline(files, previous, forceRaise = [], config = defaultConfig, armed = armedBuckets(config)) {
  const refused = previous ? compareToBaseline(files, previous, config).raised.filter((r) => armed.has(r.bucket) && !forceRaise.includes(r.bucket)) : [];
  return { baseline: refused.length ? previous : { version: 1, files }, refused };
}

// ---------- CLI ----------

function parseArgs(argv, config) {
  const args = { json: false, list: false, files: false, update: false, bucket: null, path: null, forceRaise: [], strict: false };
  const value = (i, name) => {
    if (argv[i] === undefined) throw new Error(`${name} needs a value`);
    return argv[i];
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') args.json = true;
    else if (a === '--list') args.list = true;
    else if (a === '--strict') args.strict = true;
    else if (a === '--files') args.files = true;
    else if (a === '--update-baseline') args.update = true;
    else if (a === '--bucket') args.bucket = value(++i, a);
    else if (a === '--path') args.path = value(++i, a);
    else if (a === '--force-raise') args.forceRaise.push(...value(++i, a).split(',').filter(Boolean));
    else throw new Error(`unknown argument: ${a}`);
  }
  for (const b of [args.bucket, ...args.forceRaise]) {
    if (b && !config.BUCKETS[b]) throw new Error(`unknown bucket: ${b} (known: ${Object.keys(config.BUCKETS).join(', ')})`);
  }
  return args;
}

export function main(argv = process.argv.slice(2), { root = REPO, config = defaultConfig, log = console.log, err = console.error } = {}) {
  let args;
  let all;
  let armed;
  try {
    args = parseArgs(argv, config);
    if (args.update && (args.path || args.bucket)) throw new Error('--update-baseline needs a full run; drop --path and --bucket');
    armed = armedBuckets(config, args.strict);
    all = scanTree({ root, config, pathGlob: args.path });
  } catch (e) {
    err(`i18n-lint: ${e.message}`);
    return 1;
  }
  const baselinePath = path.join(root, config.BASELINE_FILE);
  const previous = fs.existsSync(baselinePath) ? JSON.parse(fs.readFileSync(baselinePath, 'utf8')) : null;
  const files = countFiles(all, config);

  if (args.update) {
    const { baseline, refused } = nextBaseline(files, previous, args.forceRaise, config, armed);
    for (const r of refused) err(`i18n-lint: refused to raise ${r.bucket} from ${r.baseline} to ${r.count}; move the text into the catalog, or pass --force-raise ${r.bucket}.`);
    if (refused.length) return 1;
    for (const r of previous ? compareToBaseline(files, previous, config).raised : []) {
      if (!armed.has(r.bucket)) err(`i18n-lint: warning: ${r.bucket} is not armed; its baseline goes up from ${r.baseline} to ${r.count}.`);
    }
    fs.mkdirSync(path.dirname(baselinePath), { recursive: true });
    fs.writeFileSync(baselinePath, `${JSON.stringify(baseline, null, 2)}\n`);
    log(`i18n-lint: baseline written: ${config.BASELINE_FILE}`);
    return 0;
  }

  const inScope = (r) => !args.bucket || r.bucket === args.bucket;
  const cmp = compareToBaseline(files, previous, config);
  // A --path run sees part of the tree, so its counts cannot be compared.
  const rows = cmp.rows.filter(inScope).map((r) => ({ ...r, armed: armed.has(r.bucket) }));
  const raised = args.path ? [] : cmp.raised.filter(inScope);
  const changed = args.path ? [] : cmp.changed.filter(inScope);
  const violations = all.filter((v) => inScope({ bucket: bucketOf(v.file, config) }));
  const strict = strictViolations(violations, config);
  // Only armed buckets fail the run; what happens in the others is a warning.
  const failing = { raised: raised.filter((r) => armed.has(r.bucket)), changed: changed.filter((r) => armed.has(r.bucket)) };
  const warning = { raised: raised.filter((r) => !armed.has(r.bucket)), changed: changed.filter((r) => !armed.has(r.bucket)) };
  const failed = !previous || strict.length > 0 || failing.raised.length > 0 || failing.changed.length > 0;
  const kinds = Object.fromEntries(KINDS.map((k) => [k, violations.filter((v) => v.kind === k).length]));

  if (args.json) {
    log(JSON.stringify({ ok: !failed, baselineFound: Boolean(previous), buckets: rows, kinds, files, strict, raised, changed, violations }, null, 2));
    return failed ? 1 : 0;
  }

  log('i18n-lint: hardcoded text (count, baseline, delta)');
  for (const r of rows) log(`  ${r.bucket.padEnd(16)} ${String(r.count).padStart(6)} ${String(r.baseline).padStart(6)} ${String(r.delta > 0 ? `+${r.delta}` : r.delta).padStart(6)}${r.armed ? '  armed' : ''}`);
  log(`  by kind: ${KINDS.map((k) => `${k} ${kinds[k]}`).join(', ')}`);
  if (args.files) for (const [f, n] of Object.entries(files)) if (inScope({ bucket: bucketOf(f, config) })) log(`  ${String(n).padStart(5)}  ${f}`);
  if (args.list) for (const v of violations) log(`  ${v.file}:${v.line}  ${v.kind}  ${v.text}`);

  if (!previous) err(`i18n-lint: ${config.BASELINE_FILE} is missing; run --update-baseline once to create it.`);
  if (strict.length) {
    err(`\nZero tolerance (${strict.length}):`);
    for (const v of strict) err(`  ${v.file}:${v.line}  ${v.kind}  ${v.text}`);
  }
  const listRises = (part) => {
    for (const r of part.raised) err(`  ${r.bucket}: ${r.count} > ${r.baseline}`);
    for (const c of part.changed.filter((x) => x.count > x.baseline && part.raised.some((r) => r.bucket === x.bucket))) {
      err(`  ${c.file}: ${c.count} > ${c.baseline}`);
    }
  };
  if (previous && failing.raised.length) {
    err('\nMore hardcoded text than the baseline allows:');
    listRises(failing);
    err('See the strings with --path <file> --list. Move them into the catalog, or opt out with "i18n-lint-disable-line -- <reason>".');
  } else if (previous && failing.changed.length) {
    err(`\nThe baseline is out of date for ${failing.changed.length} file(s); it must follow every drop and move, or it leaves room for new text:`);
    for (const c of failing.changed.slice(0, 20)) err(`  ${c.file}: ${c.count}, baseline ${c.baseline}`);
    err('Run "node scripts/i18n-lint.mjs --update-baseline" and commit the baseline.');
  }
  if (previous && warning.raised.length) {
    err('\nWARNING (not failing, bucket not armed): more hardcoded text than the baseline records:');
    listRises(warning);
  } else if (previous && warning.changed.length) {
    err(`\nWARNING (not failing, bucket not armed): the baseline is out of date for ${warning.changed.length} file(s).`);
  }
  if (args.path) log('(--path given: no comparison with the baseline; strict paths still apply.)');
  if (!failed) log('i18n-lint: ok');
  return failed ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
