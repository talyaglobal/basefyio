#!/usr/bin/env node
// Counts the error texts of the API that carry no code, so a dashboard can only show them in English, and keeps
// that number from growing (scripts/api-error-lint.baseline.json, per module). It also compares every
// `coded('CODE', text, details)` with the dashboard's English catalog: same text, same arguments.
//
//   node scripts/api-error-lint.mjs                     check
//   node scripts/api-error-lint.mjs --list [--module modules/storage]
//   node scripts/api-error-lint.mjs --json
//   node scripts/api-error-lint.mjs --update-baseline   after the number went down
//
// It reads the syntax only: a text that reaches the exception through a variable counts as one without a code.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import * as defaultConfig from './api-error-lint.config.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let tsModule;
function loadTypescript() {
  if (tsModule) return tsModule;
  for (const app of ['apps/admin-ui', 'apps/platform-api', 'apps/website']) {
    try {
      return (tsModule = createRequire(path.join(REPO, app, 'package.json'))('typescript'));
    } catch {
      /* not installed there, try the next app */
    }
  }
  throw new Error('typescript not found; run "npm ci" in apps/admin-ui first');
}

export const moduleOf = (file) => {
  const parts = file.split('/');
  return parts.length > 2 ? parts.slice(0, 2).join('/') : parts[0];
};

/** The text of an expression as pieces: strings, and `{ expr }` for what is only known at run time. Null: not a text. */
function pieces(ts, node, consts, depth = 0) {
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node)) return pieces(ts, node.expression, consts, depth);
  if (ts.isStringLiteralLike(node)) return [node.text];
  if (ts.isTemplateExpression(node)) {
    // A constant inside a template is a value that is also known here: the catalog may name it or spell it out.
    return [node.head.text, ...node.templateSpans.flatMap((s) => [{ expr: s.expression.getText(), text: known(ts, s.expression, consts, depth) }, s.literal.text])];
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = pieces(ts, node.left, consts, depth);
    const right = pieces(ts, node.right, consts, depth);
    return left && right ? [...left, ...right] : null;
  }
  const name = ts.isIdentifier(node) ? node.text : ts.isPropertyAccessExpression(node) ? node.name.text : null;
  const value = name && depth < 3 ? consts.get(name) : undefined;
  return value ? pieces(ts, value, consts, depth + 1) : null;
}

const known = (ts, node, consts, depth) => {
  const parts = pieces(ts, node, consts, depth);
  return parts?.every((p) => typeof p === 'string') ? parts.join('') : undefined;
};

/** `const NAME = 'text'` and `static readonly NAME = 'text'` of all files; a name with two values is left out. */
function textConstants(ts, sources) {
  const found = new Map();
  for (const sf of sources) {
    const visit = (node) => {
      if ((ts.isVariableDeclaration(node) || ts.isPropertyDeclaration(node)) && node.initializer && ts.isIdentifier(node.name) && /^[A-Z][A-Z\d_]+$/.test(node.name.text)) {
        const name = node.name.text;
        const same = found.get(name);
        if (same === undefined) found.set(name, node.initializer);
        else if (same && same.getText() !== node.initializer.getText()) found.set(name, null);
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return found;
}

const property = (ts, object, name) =>
  object.properties.find((p) => (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) && p.name.getText() === name);

/** Names of the properties of `{ … }`; `open` when a spread or a variable hides some. */
function detailNames(ts, node) {
  if (!node) return { names: [], open: false };
  if (!ts.isObjectLiteralExpression(node)) return { names: [], open: true };
  return {
    names: node.properties.filter((p) => p.name).map((p) => p.name.getText().replace(/^['"]|['"]$/g, '')),
    open: node.properties.some((p) => ts.isSpreadAssignment(p)),
  };
}

/** Everything the lint knows about a set of files: `[{ file, source }]` with paths below SOURCE. */
export function scan(files) {
  const ts = loadTypescript();
  const sources = files.map(({ file, source }) => ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true));
  const consts = textConstants(ts, sources);
  const uncoded = [];
  const coded = [];
  let exceptions = 0;

  for (const sf of sources) {
    const file = sf.fileName;
    const at = (node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
    const short = (node) => node.getText(sf).replace(/\s+/g, ' ').slice(0, 160);
    const addCoded = (node, codeNode, textNode, detailsNode) => {
      const code = pieces(ts, codeNode, consts);
      if (code?.length !== 1 || typeof code[0] !== 'string') return;
      coded.push({ file, line: at(node), code: code[0], text: textNode ? pieces(ts, textNode, consts) : null, ...detailNames(ts, detailsNode), call: ts.isCallExpression(node) });
    };
    // Whether the argument of an exception carries a code; a conditional is one text per branch.
    const judge = (exception, arg) => {
      if (arg && ts.isParenthesizedExpression(arg)) return judge(exception, arg.expression);
      if (arg && ts.isConditionalExpression(arg)) {
        judge(exception, arg.whenTrue);
        judge(exception, arg.whenFalse);
        return;
      }
      exceptions += 1;
      if (arg && ts.isObjectLiteralExpression(arg)) {
        const code = property(ts, arg, 'code');
        if (code) {
          const text = property(ts, arg, 'message');
          const details = property(ts, arg, 'details');
          if (ts.isPropertyAssignment(code)) addCoded(arg, code.initializer, text && ts.isPropertyAssignment(text) ? text.initializer : null, details && ts.isPropertyAssignment(details) ? details.initializer : undefined);
          return;
        }
        if (arg.properties.some((p) => ts.isSpreadAssignment(p))) return;
      }
      if (arg && ts.isCallExpression(arg)) {
        const callee = arg.expression.getText(sf);
        if (/^(coded|codedBody|migrationRefusal|authError\.\w+)$/.test(callee)) return;
      }
      // By convention a value called `refusal` is a CodedError (common/errors/coded.ts), made somewhere else.
      if (arg && /^(\w+\.)?refusal$/.test(arg.getText(sf))) return;
      uncoded.push({ file, line: at(exception), text: arg ? short(arg) : `${exception.expression.getText(sf)}()` });
    };
    const visit = (node) => {
      if (ts.isNewExpression(node) && /Exception$/.test(node.expression.getText(sf))) judge(node, node.arguments?.[0]);
      if (ts.isCallExpression(node) && node.expression.getText(sf) === 'coded' && node.arguments.length >= 2) {
        addCoded(node, node.arguments[0], node.arguments[1], node.arguments[2]);
      }
      // `@Matches(re, { message })`: a rule with a text of its own and no code for it.
      if (ts.isDecorator(node) && ts.isCallExpression(node.expression)) {
        for (const a of node.expression.arguments) {
          if (ts.isObjectLiteralExpression(a) && property(ts, a, 'message') && !property(ts, a, 'context')) {
            exceptions += 1;
            uncoded.push({ file, line: at(node), text: short(node) });
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return { exceptions, uncoded, coded };
}

// ---------- the catalog ----------

/** ICU text as pieces, or null for a plural or a select, whose sentences are the catalog's own. */
export function icuPieces(message) {
  const out = [''];
  for (let i = 0; i < message.length; i++) {
    const c = message[i];
    if (c === "'" && message[i + 1] === "'") {
      out[out.length - 1] += "'";
      i += 1;
    } else if (c === "'" && /[{}<>]/.test(message[i + 1] ?? '')) {
      const end = message.indexOf("'", i + 1);
      out[out.length - 1] += message.slice(i + 1, end < 0 ? undefined : end);
      i = end < 0 ? message.length : end;
    } else if (c === '{') {
      const arg = /^\{\s*(\w+)\s*(?:,\s*number\s*)?\}/.exec(message.slice(i));
      if (!arg) return null;
      out.push({ arg: arg[1] }, '');
      i += arg[0].length - 1;
    } else out[out.length - 1] += c;
  }
  return out;
}

const icuArguments = (message) => [...new Set([...message.replace(/'\{[^']*'/g, '').matchAll(/\{\s*(\w+)\s*(?:,|\})/g)].map((m) => m[1]))];
const skeleton = (parts, spell = false) => parts.map((p) => (typeof p === 'string' ? p : spell && p.text !== undefined ? p.text : '\u0000')).join('');

/** What is wrong between the codes of the API and the catalog. */
export function compareWithCatalog(coded, catalog, config = defaultConfig) {
  const problems = [];
  for (const c of coded) {
    const message = Object.prototype.hasOwnProperty.call(catalog, c.code) ? catalog[c.code] : undefined;
    const where = `${c.file}:${c.line}  ${c.code}`;
    if (message === undefined) {
      if (c.call) problems.push(`${where}: no message in the dashboard's catalog`);
      continue;
    }
    if (!c.open) {
      const missing = icuArguments(message).filter((a) => !c.names.includes(a));
      // `other {…}` branches look like arguments only when they hold one word: a select is read by its own names.
      if (missing.length && icuPieces(message)) problems.push(`${where}: the catalog needs ${missing.join(', ')}, the details do not give it`);
    }
    const parts = icuPieces(message);
    if (!parts || !c.text || c.code in config.REWORDED || !c.call) continue;
    if (skeleton(parts) !== skeleton(c.text) && skeleton(parts) !== skeleton(c.text, true)) problems.push(`${where}: another text than the catalog\n      API:     ${c.text.map((p) => (typeof p === 'string' ? p : `{${p.expr}}`)).join('')}\n      catalog: ${message}`);
  }
  return problems;
}

// ---------- running ----------

function readTree(root, config) {
  const base = path.join(root, config.SOURCE);
  const files = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.ts') && !config.TEST_FILE.test(e.name)) files.push({ file: path.relative(base, p).split(path.sep).join('/'), source: fs.readFileSync(p, 'utf8') });
    }
  };
  walk(base);
  return files;
}

export const countModules = (uncoded) => {
  const counts = {};
  for (const u of uncoded) counts[moduleOf(u.file)] = (counts[moduleOf(u.file)] ?? 0) + 1;
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => (a < b ? -1 : 1)));
};

export function compareCounts(counts, baseline) {
  const names = [...new Set([...Object.keys(counts), ...Object.keys(baseline)])].sort();
  const rows = names.map((name) => ({ name, count: counts[name] ?? 0, baseline: baseline[name] ?? 0 }));
  return { rows, raised: rows.filter((r) => r.count > r.baseline), lowered: rows.filter((r) => r.count < r.baseline) };
}

export function main(argv = process.argv.slice(2), { root = REPO, config = defaultConfig, log = console.log, err = console.error } = {}) {
  const flag = (name) => argv.includes(name);
  const only = argv.includes('--module') ? argv[argv.indexOf('--module') + 1] : null;
  const unknown = argv.filter((a, i) => a.startsWith('--') && !['--list', '--json', '--module', '--update-baseline', '--force-raise'].includes(a) && argv[i - 1] !== '--module');
  if (unknown.length) {
    err(`api-error-lint: unknown argument: ${unknown.join(' ')}`);
    return 1;
  }
  const { exceptions, uncoded, coded } = scan(readTree(root, config));
  const catalog = Object.assign({}, ...config.CATALOGS.map((f) => JSON.parse(fs.readFileSync(path.join(root, f), 'utf8'))));
  const problems = compareWithCatalog(coded, catalog, config);
  const counts = countModules(uncoded);
  const file = path.join(root, config.BASELINE_FILE);
  const previous = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
  const { rows, raised, lowered } = compareCounts(counts, previous ?? {});

  if (flag('--update-baseline')) {
    if (previous && raised.length && !flag('--force-raise')) {
      for (const r of raised) err(`api-error-lint: refused to raise ${r.name} from ${r.baseline} to ${r.count}; give the text a code, or pass --force-raise.`);
      return 1;
    }
    fs.writeFileSync(file, `${JSON.stringify(counts, null, 2)}\n`);
    log(`api-error-lint: baseline written: ${config.BASELINE_FILE}`);
    return 0;
  }

  // A drop must be recorded as well, or it leaves room for new texts without a code.
  const failed = !previous || raised.length > 0 || lowered.length > 0 || problems.length > 0;
  if (flag('--json')) {
    log(JSON.stringify({ ok: !failed, exceptions, uncoded: uncoded.length, codes: new Set(coded.map((c) => c.code)).size, modules: rows, problems, texts: uncoded }, null, 2));
    return failed ? 1 : 0;
  }
  log(`api-error-lint: ${uncoded.length} of ${exceptions} error texts of the API carry no code (${new Set(coded.map((c) => c.code)).size} codes)`);
  for (const r of rows) if (!only || r.name === only) log(`  ${r.name.padEnd(34)} ${String(r.count).padStart(5)} ${String(r.baseline).padStart(5)}`);
  if (flag('--list')) for (const u of uncoded) if (!only || moduleOf(u.file) === only) log(`  ${u.file}:${u.line}  ${u.text}`);
  if (!previous) err(`api-error-lint: ${config.BASELINE_FILE} is missing; run --update-baseline once to create it.`);
  else {
    if (raised.length) {
      err('\nMore error texts without a code than the baseline allows (see them with --list --module <name>):');
      for (const r of raised) err(`  ${r.name}: ${r.count} > ${r.baseline}`);
      err("Give the text a code: throw new BadRequestException(coded('CODE', 'text', { … })), and the dashboard's serverErrors.json its message.");
    }
    if (lowered.length) err(`\nThe baseline is out of date (${lowered.map((r) => r.name).join(', ')}). Run "node scripts/api-error-lint.mjs --update-baseline" and commit it.`);
  }
  if (problems.length) {
    err(`\nThe API and the dashboard's catalog disagree (${problems.length}):`);
    for (const p of problems) err(`  ${p}`);
  }
  if (!failed) log('api-error-lint: ok');
  return failed ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main();
