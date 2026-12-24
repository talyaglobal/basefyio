import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import * as ts from 'typescript';
import { CONSOLE_TEXTS } from './console-texts';
import { JOB_FAILURES } from './job-failures';
import { textCode } from './text-codes';
import { SERVER_TEXTS } from './texts';

const MODULES = join(__dirname, '../../modules');

/** The services that write report lines besides source-migration/**. */
const SERVICES = [
  'projects/supabase-import.service.ts',
  'projects/project-archive-import.service.ts',
  'queue/import.processor.ts',
  'data-import/data-import.processor.ts',
  'data-import/lib/file-parser.ts',
  'data-import/lib/type-inferrer.ts',
];

interface ReportLine {
  file: string;
  line: number;
  /** The English text with every expression in it as `{expression}`. */
  text: string;
}

const code = (node: ts.Node, src: ts.SourceFile) => `{${node.getText(src).replace(/\s+/g, ' ').replace(/[{}]/g, '')}}`;

/** Every text an expression can be: both sides of a condition, and a sum of strings in one piece. */
function texts(node: ts.Expression, src: ts.SourceFile): string[] {
  if (ts.isStringLiteralLike(node)) return [node.text];
  if (ts.isParenthesizedExpression(node)) return texts(node.expression, src);
  if (ts.isConditionalExpression(node)) return [...texts(node.whenTrue, src), ...texts(node.whenFalse, src)];
  if (ts.isTemplateExpression(node)) {
    let out = [node.head.text];
    for (const span of node.templateSpans) {
      const values = ts.isConditionalExpression(span.expression) ? texts(span.expression, src) : [code(span.expression, src)];
      out = out.flatMap((head) => values.map((v) => head + v + span.literal.text));
    }
    return out;
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    return texts(node.left, src).flatMap((a) => texts(node.right, src).map((b) => a + b));
  }
  return [code(node, src)];
}

/** A sentence, not a key or a lone placeholder. */
const isSentence = (text: string) => /[a-z]{3}.* .*/i.test(text.replace(/\{.*?\}/g, ''));

/** The lines the import, migration and restore services can put into a report, a listing or a progress update. */
function reportLines(): ReportLine[] {
  const files = SERVICES.map((f) => join(MODULES, f));
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, e.name);
      if (e.isDirectory()) walk(path);
      else if (/\.ts$/.test(e.name) && !/spec\.ts$|fixture|test/.test(path.slice(MODULES.length))) files.push(path);
    }
  };
  walk(join(MODULES, 'source-migration'));

  const found: ReportLine[] = [];
  for (const file of files) {
    const src = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.ES2022, true);
    const add = (node: ts.Expression) => {
      const line = src.getLineAndCharacterOfPosition(node.getStart(src)).line + 1;
      for (const text of texts(node, src)) if (isSentence(text)) found.push({ file: relative(MODULES, file), line, text });
    };
    const visit = (node: ts.Node, fn: string) => {
      if ((ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) && node.name) fn = node.name.getText(src);
      if (ts.isCallExpression(node)) {
        const callee = node.expression.getText(src);
        if (/arnings\)?\.(push|unshift|add)$|^warn$/.test(callee)) node.arguments.forEach(add);
        if (/^(report|onProgress|progress)$/.test(callee) && node.arguments[0] && !ts.isObjectLiteralExpression(node.arguments[0])) {
          add(node.arguments[0]);
        }
      }
      if (ts.isPropertyAssignment(node) && /^(reason|note|warning|detail)$/.test(node.name.getText(src))) add(node.initializer);
      if (ts.isReturnStatement(node) && node.expression && /arning|Note|Reason|Failure/.test(fn)) add(node.expression);
      if (ts.isVariableDeclaration(node) && node.initializer && /WARN|arning|reason|note/i.test(node.name.getText(src))) add(node.initializer);
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && /\.note$|reason$/i.test(node.left.getText(src))) {
        add(node.right);
      }
      ts.forEachChild(node, (child) => visit(child, fn));
    };
    visit(src, '');
  }
  return found;
}

const SAMPLES = ['7', '1.5 GB', 'abc', '', 'Document was refused by the document store'];

/**
 * The line as it could read at run time, once for every way to fill in up to four values. Values past the fourth
 * take the sample of the fourth.
 */
function* examples(text: string): Generator<string> {
  const parts = text.split(/\{[^{}]*\}/);
  const slots = Math.min(parts.length - 1, 4);
  for (let n = 0; n < SAMPLES.length ** slots; n++) {
    let out = parts[0];
    for (let i = 1; i < parts.length; i++) out += SAMPLES[Math.floor(n / SAMPLES.length ** Math.min(i - 1, slots - 1)) % SAMPLES.length] + parts[i];
    yield out;
  }
}

/** Lines without a code on purpose. */
const WITHOUT_CODE: Array<[why: string, is: (l: ReportLine) => boolean]> = [
  [
    'the detail of a project activity entry, not a report line',
    ({ text }) => /was cancelled before completion\.|^\{progress\.database\.\w+\}|^\{rowsInserted/.test(text),
  ],
  [
    'why pg_dump did not run: technical text, quoted in a line that has a code',
    ({ file, text }) =>
      file.endsWith('pg-dump-child.ts') ||
      /^(pg_dump exited|the source (address was refused|reported an unreadable)|no (direct route|reason)|none of the)|^\{childReason\}|^\{step\} failed/.test(text),
  ],
  ['a type table for the reader of the code', ({ file, text }) => /-types\.ts$/.test(file) && !/\.$|^NULL|^Attributes/.test(text)],
];

/** Lines the reader of the services sees in pieces, whole. */
const IN_PIECES: Array<[start: string, whole: string[]]> = [
  [
    '{line} The database password was rejected',
    ['Could not reach the source database directly (timeout). Tables protected by RLS may have imported empty; passwords were not carried. The database password was rejected — check Supabase → Settings → Database.'],
  ],
  [
    'Auth: passwords were not carried over, because {why}',
    ['the source database could not be read', 'reading them needs the source database password'].map(
      (why) => `Auth: passwords were not carried over, because ${why}. Users keep their accounts and ids and can sign in after a password reset; a sync with the database password brings the passwords over.`,
    ),
  ],
  ['Document {limit.reason}', ['Document larger than the 1024 KB document limit', 'Document nested deeper than 8 levels', 'Document holds an array with more than 1000 items']],
  ['{limits} {of} documents', ['3 of 50 sampled documents in posts break the document size, nesting (8) or array (1000) limits and would be skipped.']],
  ['{tooBig} {of} documents', ['3 of 50 sampled documents in posts break the document size (1024 KB), nesting (8) or array (1000) limits and would be skipped.']],
  ...['{keys}', '{s.keys}', '{sample.keys}'].map((n): [string, string[]] => [
    `${n} {of} documents`,
    ['3 of 50 sampled documents in posts have field names with "." or a leading "$" and would be skipped.'],
  ]),
  ['{sample.binary} {of} documents', ['3 of 50 sampled documents in posts are not JSON objects (binary or a bare value) and would be skipped.']],
];

describe('SERVER_TEXTS', () => {
  const lines = reportLines();

  it('has a code for every line the import, migration and restore services write', () => {
    expect(lines.length).toBeGreaterThan(400);
    const missing = lines.filter((line) => {
      if (WITHOUT_CODE.some(([, is]) => is(line))) return false;
      const pieces = IN_PIECES.find(([start]) => line.text.startsWith(start));
      return pieces ? !pieces[1].every((whole) => textCode(whole)) : ![...examples(line.text)].some((e) => textCode(e));
    });
    expect(missing.map((l) => `${l.file}:${l.line} ${l.text}`)).toEqual([]);
  });

  it('keeps no exception that no line needs', () => {
    expect(WITHOUT_CODE.filter(([, is]) => !lines.some(is)).map(([why]) => why)).toEqual([]);
    expect(IN_PIECES.filter(([start]) => !lines.some((l) => l.text.startsWith(start))).map(([start]) => start)).toEqual([]);
  });

  it('has a text for every code in the dashboard, with the same values', () => {
    const catalog: Record<string, string> = JSON.parse(
      readFileSync(join(__dirname, '../../../../admin-ui/messages/en/serverTexts.json'), 'utf8'),
    );
    const names = (text: string, pattern: RegExp) => new Set([...text.matchAll(pattern)].map((m) => m[1]));
    const wrong: string[] = [];
    for (const [code, text] of SERVER_TEXTS) {
      if (typeof catalog[code] !== 'string') wrong.push(`${code}: no text`);
      const sent = names(text, /\{(\w+)(?:#|%|@!|@)?\}/g);
      for (const used of names(catalog[code] ?? '', /\{(\w+)(?=[,}])/g)) {
        if (!sent.has(used)) wrong.push(`${code}: {${used}} is not in "${text}"`);
      }
    }
    expect(wrong).toEqual([]);
    // DRILL_RESULT comes from the columns of a restore check, not from its text.
    const codes = new Set([...SERVER_TEXTS, ...JOB_FAILURES, ...CONSOLE_TEXTS].map(([code]) => code).concat('DRILL_RESULT'));
    expect(Object.keys(catalog).filter((code) => !codes.has(code))).toEqual([]);
  });
});
