import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import * as ts from 'typescript';
import { JOB_FAILURES } from './job-failures';
import { jobFailureCode, withJobTextCodes } from './text-codes';

const MODULES = join(__dirname, '../../modules');
const SOURCES = join(MODULES, 'source-migration/sources');

/** The workers of the import, migration and export jobs. */
const WORKERS = [
  join(MODULES, 'queue/import.processor.ts'),
  join(MODULES, 'queue/export.processor.ts'),
  join(MODULES, 'data-import/data-import.processor.ts'),
  join(MODULES, 'source-migration/job/import-jobs.ts'),
  ...readdirSync(SOURCES, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .flatMap((d) => readdirSync(join(SOURCES, d.name)).map((f) => join(SOURCES, d.name, f)))
    .filter((f) => f.endsWith('-migration.service.ts')),
];

/** Errors that end no job: they are caught in the same file, or refuse the request that would start one. */
const NO_JOB = [/^tables must be a list/, /^Select at least one table/, /^At most .* tables can be selected/, /is not a public\.table name$/, /^the name points outside its bucket/, /^no redis$/];

/** `new Error('...')` of a file, each value in the text as a sample. */
function errorTexts(file: string): string[] {
  const src = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.ES2022, true);
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isNewExpression(node) && /^(Unrecoverable)?Error$/.test(node.expression.getText(src))) {
      const arg = node.arguments?.[0];
      if (arg && ts.isStringLiteralLike(arg)) found.push(arg.text);
      if (arg && ts.isTemplateExpression(arg)) {
        const sample = (e: ts.Expression) => {
          const code = e.getText(src);
          if (/formatBytes/.test(code)) return '1.5 GB';
          if (/MESSAGES|CONNECT_FAILED/.test(code)) return 'This server version cannot be migrated.';
          if (/DID_NOT_CONNECT/.test(code)) return 'could not connect with these credentials';
          return /RETRIES|\blimit|MAX_/.test(code) ? '3' : 'x';
        };
        found.push(arg.head.text + arg.templateSpans.map((s) => sample(s.expression) + s.literal.text).join(''));
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(src);
  return found;
}

describe('JOB_FAILURES', () => {
  it('has a code for every reason a worker writes', () => {
    const texts = WORKERS.flatMap(errorTexts).filter((t) => !NO_JOB.some((is) => is.test(t)));
    expect(texts.length).toBeGreaterThan(30);
    expect([...new Set(texts)].filter((t) => !jobFailureCode(t))).toEqual([]);
  });

  it('has a text in the dashboard for every code, with values the code sends', () => {
    const catalog = (name: string): Record<string, string> =>
      JSON.parse(readFileSync(join(__dirname, `../../../../admin-ui/messages/en/${name}.json`), 'utf8'));
    const texts = { ...catalog('serverErrors'), ...catalog('serverTexts') };
    const names = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].map((m) => m[1]);
    const wrong = JOB_FAILURES.flatMap(([code, text]) => {
      if (typeof texts[code] !== 'string') return [`${code}: no text`];
      const sent = names(text, /\{(\w+)(?:#|%|@!|@)?\}/g);
      return names(texts[code], /\{(\w+)(?=[,}])/g).filter((n) => !sent.includes(n)).map((n) => `${code}: {${n}} is not in "${text}"`);
    });
    expect(wrong).toEqual([]);
  });

  it('reads the values, a reason inside the reason and the refusals of a source check', () => {
    expect(jobFailureCode('The selected tables hold 1.5 GB; this team can migrate up to 500 MB.')).toEqual({
      code: 'JOB_TABLES_TOO_LARGE',
      params: { sizeBytes: 1.5 * 1024 ** 3, limitBytes: 500 * 1024 ** 2 },
    });
    expect(jobFailureCode('The server refused the user name, password or database name.')).toEqual({ code: 'SOURCE_LOGIN_REFUSED' });
    const removed = 'The import file could not be read. The new table was removed, so you can fix the problem and import again with the same name.';
    expect(jobFailureCode(removed)).toEqual({
      code: 'JOB_TABLE_REMOVED',
      params: { reason: 'The import file could not be read.' },
      nested: { reason: { code: 'JOB_FILE_UNREADABLE' } },
    });
  });

  it('leaves an error of another program, and the answer for an unknown job, without a code', () => {
    expect(jobFailureCode('duplicate key value violates unique constraint "todos_pkey"')).toBeNull();
    expect(jobFailureCode('Job not found')).toBeNull();
  });

  it('puts the code beside the reason of a failed job', () => {
    const status = { id: '1', state: 'failed', failedReason: 'Migration cancelled by user' };
    expect(withJobTextCodes(status)).toEqual({ ...status, failedCode: { code: 'JOB_CANCELLED' } });
    const unknown = { id: '1', state: 'failed', failedReason: 'ECONNRESET' };
    expect(withJobTextCodes(unknown)).toEqual(unknown);
  });
});
