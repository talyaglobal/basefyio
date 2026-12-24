import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import * as ts from 'typescript';
import { examples, texts, type Resolve } from '../../../test/source-texts';
import { recordFunctionsActivity } from '../../modules/edge-functions/functions-audit';
import { ACTIVITY_TEXTS } from './activity-texts';
import { activityCodes } from './text-codes';

const SRC = join(__dirname, '../..');

interface Written {
  /** file:line of the writer */
  at: string;
  titles: string[];
  details: string[];
}

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return sources(path);
    return /\.ts$/.test(e.name) && !/spec\.ts$/.test(e.name) ? [path] : [];
  });
}

const parse = (file: string) => ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.ES2022, true);

function each(node: ts.Node, visit: (node: ts.Node) => void) {
  visit(node);
  ts.forEachChild(node, (child) => each(child, visit));
}

const calls = (src: ts.Node, callee: RegExp) => {
  const found: ts.CallExpression[] = [];
  each(src, (n) => {
    if (ts.isCallExpression(n) && callee.test(n.expression.getText().replace(/\s+|[?!]/g, ''))) found.push(n);
  });
  return found;
};

/** Follows a constant of the file to its value and a parameter to what the callers in the file pass. */
function follow(src: ts.SourceFile): Resolve {
  return (node) => {
    if (ts.isAsExpression(node)) return [node.expression];
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) return [node.left, node.right].filter((n) => !ts.isStringLiteral(n) || n.text);
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && /^(slice|trim)$/.test(node.expression.name.text)) {
      return [node.expression.expression];
    }
    // `typeof raw === 'string' ? raw.trim() : ''`: the empty side is refused before anything is written.
    if (ts.isConditionalExpression(node) && ts.isCallExpression(node.whenTrue) && ts.isStringLiteral(node.whenFalse) && !node.whenFalse.text) return [node.whenTrue];
    if (!ts.isIdentifier(node)) return undefined;
    let found: ts.Expression[] | undefined;
    for (let scope: ts.Node | undefined = node.parent; scope && !found; scope = scope.parent) {
      if (ts.isBlock(scope) || ts.isSourceFile(scope)) {
        for (const s of scope.statements) {
          if (!ts.isVariableStatement(s)) continue;
          for (const d of s.declarationList.declarations) if (d.name.getText() === node.text && d.initializer) found = [d.initializer];
        }
      }
      if (ts.isMethodDeclaration(scope) || ts.isFunctionDeclaration(scope)) {
        const index = scope.parameters.findIndex((p) => p.name.getText() === node.text);
        if (index < 0) continue;
        const passed = calls(src, new RegExp(`^(this\\.)?${scope.name!.getText()}$`)).flatMap((c) => c.arguments[index] ?? []);
        return passed.length ? passed : undefined;
      }
    }
    return found;
  };
}

const field = (object: ts.ObjectLiteralExpression, name: string): ts.Expression | undefined => {
  const p = object.properties.find((q) => q.name?.getText() === name);
  return p && ts.isPropertyAssignment(p) ? p.initializer : p && ts.isShorthandPropertyAssignment(p) ? p.name : undefined;
};

/** Every place that writes a row of the activity log, with all titles and details it can write. */
function writers(): Written[] {
  const found: Written[] = [];
  for (const file of sources(SRC)) {
    const text = readFileSync(file, 'utf8');
    // The service itself, and the one writer of the functions rows, whose titles are tested by running it.
    if (!/activity/i.test(text) || /project-activity\.service|functions-audit/.test(file)) continue;
    const src = parse(file);
    for (const call of calls(src, /activity\w*\.append$|projectActivityLog\.create$|recordFunctionsActivity$/i)) {
      let row = call.arguments.find(ts.isObjectLiteralExpression);
      const data = row && field(row, 'data');
      if (data && ts.isObjectLiteralExpression(data)) row = data;
      const title = row && field(row, 'title');
      const at = `${relative(SRC, file)}:${src.getLineAndCharacterOfPosition(call.getStart()).line + 1}`;
      if (!row || !title) {
        found.push({ at, titles: ['no title found: teach this spec to read the writer'], details: [] });
        continue;
      }
      const detail = field(row, 'detail');
      found.push({ at, titles: texts(title, follow(src)), details: detail ? texts(detail, follow(src)) : [] });
    }
  }
  return found;
}

const SAMPLES = ['7', 'abc', '1.5 GB', 'Appwrite', 'active', 'owner-only'];
const titled = (title: string) => [...examples(title, SAMPLES)].find((t) => activityCodes({ title: t }).titleCode);
const reads = (title: string, detail: string) => [...examples(detail, SAMPLES)].some((d) => activityCodes({ title, detail: d }).detailCode);

/** Details that are put together from pieces: the pieces have a test below. */
const IN_PIECES = [
  /^\{(outcome\.summary|message|reason|describeLimits\(limits\)|(warnings|changes|created)\.join\(.*\))\}(; the project API keys were reissued)?$/,
  /\(not included: \{notIncluded/,
  /^(Including|Revealed|Changed): \{(parts|fields|changes)\.join/,
  / · \{dto\.filename\} → /,
];

/** Details shown as they are, by the English with its values in braces. */
const LEFT: Array<[why: string, is: RegExp]> = [
  ['SQL and data queries, with the message of the database', /^\{(query\.replace\(.*|this\.preview\(source\))\}/],
  ['the message of the flow step or the compute instance that failed', /^\{(e\.message|String\(e\)|String\(\(err as any\)\?\.message \?\? err\))\}$/],
  ['the name of a project, a file, a function, an extension, an index or a key', /^\{((this\.stripDeletedSuffix\()?project\.name\)?|body\.name|name|constraintName|result\.name|filePath \|\| file\.originalname|row\.accessKeyId)\}$/],
  ['the file name of a backup or an export', /^(auto-backup|project-export)-\{project\.slug\}-\{.*\}\.zip$/],
  ['an access key id', /^BFS3\{/],
  ['a repository, a table with columns, a policy or paths, written the same in every language', /^(\{data\.owner\}\/|\{body\.table\}\(|\{(body\?\.)?table\}\.\{|\{String\(body\?\.table\)\}$|-> \{body\.foreign|\{added \.map|\{source\} → \{destination\}$)/],
  ['names of settings, columns, schemas and extensions', /^(\{Object\.keys\(body\)\.join|public, \{next\.join|\{r\.installed\.join)/],
];

const codesOf = (title: string) => ACTIVITY_TEXTS.find(([code]) => code === activityCodes({ title }).titleCode?.code)?.[2];

describe('ACTIVITY_TEXTS', () => {
  const found = writers();
  const details = found.flatMap((w) => {
    const titles = w.titles.flatMap((t) => titled(t) ?? []);
    // Why a job failed is read by job-failures.ts, which has a spec of its own.
    if (titles.some((t) => codesOf(t) === 'failure')) return [];
    return w.details.filter((d) => !/^\{(undefined|null)\}$/.test(d)).map((detail) => ({ ...w, titles, detail }));
  });

  it('has a code for every title a writer of the activity log writes', () => {
    expect(found.length).toBeGreaterThan(150);
    expect(found.flatMap((w) => w.titles.filter((t) => !titled(t)).map((t) => `${w.at} ${t}`))).toEqual([]);
  });

  it('has a code for every detail, or a reason why it is shown as it is', () => {
    const missing = details
      .filter(({ detail }) => ![...IN_PIECES, ...LEFT.map(([, is]) => is)].some((is) => is.test(detail)))
      .filter(({ titles, detail }) => !titles.some((title) => reads(title, detail)));
    expect(missing.map((w) => `${w.at} ${w.detail}`)).toEqual([]);
  });

  it('keeps no exception that no detail needs', () => {
    expect([...IN_PIECES, ...LEFT.map(([, is]) => is)].filter((is) => !details.some((w) => is.test(w.detail))).map(String)).toEqual([]);
  });

  /** What `pick` finds in a file, each text as it could read, that has no code under `title`. */
  function unread(file: string, title: string, pick: (src: ts.SourceFile) => ts.Expression[], whole = (text: string) => text) {
    const src = parse(join(SRC, 'modules', file));
    const written = pick(src).flatMap((n) => texts(n, follow(src)));
    expect(written.length).toBeGreaterThan(0);
    return written.filter((t) => !reads(title, whole(t)));
  }
  const pushedTo = (list: string) => (src: ts.SourceFile) => calls(src, new RegExp(`^${list}\\.push$`)).flatMap((c) => [...c.arguments]);

  it('reads every reason a point-in-time restore fails with', () => {
    const errors = (src: ts.SourceFile) => {
      const out: ts.Expression[] = [];
      each(src, (n) => {
        if (ts.isNewExpression(n) && n.expression.getText() === 'PitrRestoreError') out.push(n.arguments![0]);
        if (ts.isMethodDeclaration(n) && n.name.getText() === 'describeFailure') {
          each(n, (m) => {
            if (ts.isPropertyAssignment(m) && m.name.getText() === 'message' && !/^(err|message)/.test(m.initializer.getText())) out.push(m.initializer);
          });
        }
      });
      return out;
    };
    const title = 'Point-in-time recovery failed';
    const files = ['project-pitr.service.ts', 'pitr-cluster/pitr-cluster.errors.ts', 'pitr-cluster/pitr-cluster.service.ts', 'pitr-restore-jobs.service.ts'];
    const left = files.flatMap((f) => unread(`projects/${f}`, title, errors));
    // Nothing but the phase, which the test below reads.
    expect(left.filter((t) => !t.startsWith('The restore failed while {PHASE_VERB[phase]}.'))).toEqual([]);

    const phases: string[] = [];
    each(parse(join(SRC, 'modules/projects/pitr-restore-jobs.service.ts')), (n) => {
      if (ts.isVariableDeclaration(n) && n.name.getText() === 'PHASE_VERB') each(n, (m) => void (ts.isStringLiteral(m) && phases.push(m.text)));
    });
    expect(phases.length).toBeGreaterThan(5);
    for (const tail of ['Our team has been notified.', 'Your database was not changed. Our team has been notified.']) {
      expect(phases.filter((p) => !activityCodes({ title, detail: `The restore failed while ${p}. ${tail}` }).detailCode?.nested)).toEqual([]);
    }
  });

  it('reads the pieces of the details that are put together', () => {
    const changed = unread('projects/projects.service.ts', 'Data access settings changed', (src) =>
      pushedTo('changes')(src).filter((n) => !/^'(name|description|folder|tags)'$/.test(n.getText())));
    expect(changed).toEqual([]);
    expect(unread('projects/projects.service.ts', 'Project updated', (src) =>
      pushedTo('changes')(src).filter((n) => /^'/.test(n.getText())), (t) => `Changed: ${t}`)).toEqual([]);
    expect(unread('queue/export.processor.ts', 'Daily auto-backup completed', pushedTo('notIncluded'), (t) => `a.zip (not included: ${t})`)).toEqual([]);
    expect(unread('projects/project-export.service.ts', 'Project export started', pushedTo('parts'), (t) => `Including: ${t}`)).toEqual([]);
    expect(unread('projects/project-secrets.service.ts', 'Connection credentials revealed', pushedTo('fields'), (t) => `Revealed: ${t}`)).toEqual([]);
    // The file types of a bucket are shown as they are.
    expect(unread('storage/storage.controller.ts', 'Storage bucket limits updated: a', pushedTo('parts'))).toEqual(["{l.allowedMimeTypes.join(', ')}"]);
    expect(unread('source-migration/job/import-jobs.ts', 'Supabase import auto-cancelled', (src) =>
      calls(src, /^opts\.notify$/).map((c) => c.arguments[1]))).toEqual([]);
    expect(unread('projects/supabase-import.service.ts', 'Supabase import auto-cancelled', (src) =>
      calls(src, /^this\.notifyAutoCancelledJob$/).map((c) => c.arguments[1]).filter((n) => !ts.isIdentifier(n)))).toEqual([]);

    const branch = 'projects/branches/project-branch.service.ts';
    const thrown = (src: ts.SourceFile) => {
      const out: ts.Expression[] = [];
      each(src, (n) => {
        if (ts.isNewExpression(n) && n.expression.getText() === 'Error' && !/is not wired/.test(n.arguments![0].getText())) out.push(n.arguments![0]);
        // describeIgnoredRestoreErrors() writes the other half of the warnings.
        if (ts.isReturnStatement(n) && n.expression && /^`Partial copy/.test(n.expression.getText())) out.push(n.expression);
      });
      return out;
    };
    expect(unread(branch, 'Preview branch population failed', thrown, (t) => t.replace(/\{minutes\(.*?\)\}/, '20 minutes'))).toEqual([]);
    expect(unread(branch, 'Preview branch populated partially', (src) => pushedTo('warnings')(src).filter((n) => !ts.isIdentifier(n)))).toEqual([]);

    const says = (title: string, detail: string) => activityCodes({ title, detail }).detailCode?.code;
    expect(says('Missing infrastructure restored', 'database, database user, row-level security bootstrap')).toBe('ACTIVITY_DATABASE_SET_UP');
    expect(says('Backup restore verified', '12 table(s) restored, 12 count(s) compared')).toBe('DRILL_RESULT');
    expect(says('Backup restore verification skipped', 'no auto-backup exists for this project yet')).toBe('DRILL_NO_BACKUP');
    expect(says('Data import started → todos', 'CSV · a (1).csv → public.todos (existing, update)')).toBe('ACTIVITY_DATA_IMPORT_PLAN');
  });

  it('reads every title of the functions rows', async () => {
    const create = jest.fn(async (_: { data: { title: string } }) => ({}));
    const kinds = [...readFileSync(join(SRC, 'modules/edge-functions/functions-audit.ts'), 'utf8').matchAll(/^  '(functions\.\w+)': '/gm)].map((m) => m[1]);
    expect(kinds.length).toBeGreaterThan(15);
    const ofOne = /deploy|activate|delete$|trigger|schedule/;
    for (const kind of kinds) {
      const metadata = ofOne.test(kind) ? { slug: 'hello' } : {};
      await recordFunctionsActivity({ projectActivityLog: { create } } as never, { warn: jest.fn() } as never, { userId: 'u', kind, projectId: 'p', metadata });
    }
    await recordFunctionsActivity({ projectActivityLog: { create } } as never, { warn: jest.fn() } as never, {
      userId: 'u', kind: 'functions.deploy', projectId: 'p', metadata: { slug: 'hello' }, success: false,
    });
    const titles = create.mock.calls.map(([{ data }]) => data.title);
    expect(titles).toHaveLength(kinds.length + 1);
    expect(titles.filter((title) => !activityCodes({ title }).titleCode)).toEqual([]);
    expect(activityCodes({ title: titles[titles.length - 1] }).titleCode).toEqual({ code: 'ACTIVITY_FUNCTION_DEPLOY_FAILED', params: { function: 'hello' } });
  });
});

describe('activityCodes', () => {
  it('reads the values of a row', () => {
    expect(activityCodes({ title: 'SQL executed (3 statements, 1,204 rows, 41ms)', detail: 'select 1' })).toEqual({
      titleCode: { code: 'ACTIVITY_SQL_RAN_STATEMENTS', params: { statements: 3, rows: 1204, ms: 41 } },
    });
    expect(activityCodes({ title: 'Storage bucket created: docs', detail: 'Private bucket; access rule owner-only; max 5 MB; image/*, text/csv' }).detailCode).toEqual({
      code: 'ACTIVITY_PARTS',
      params: { first: 'Private bucket', rest: 'access rule owner-only; max 5 MB; image/*, text/csv' },
      nested: {
        first: { code: 'ACTIVITY_BUCKET_PRIVATE' },
        rest: {
          code: 'ACTIVITY_PARTS',
          params: { first: 'access rule owner-only', rest: 'max 5 MB; image/*, text/csv' },
          nested: {
            first: { code: 'ACTIVITY_BUCKET_RULE', params: { mode: 'owner_only' } },
            rest: {
              code: 'ACTIVITY_PARTS',
              params: { first: 'max 5 MB', rest: 'image/*, text/csv' },
              nested: { first: { code: 'ACTIVITY_BUCKET_MAX_FILE', params: { maxBytes: 5 * 1024 ** 2 } } },
            },
          },
        },
      },
    });
    expect(activityCodes({ title: 'Appwrite migration completed', detail: '1 record(s) in 2 table(s).' })).toEqual({
      titleCode: { code: 'ACTIVITY_MIGRATED', params: { source: 'Appwrite' } },
      detailCode: { code: 'ACTIVITY_MIGRATED_ROWS', params: { rows: 1, tables: 2 } },
    });
  });

  it('reads all four parts of an export', () => {
    const { detailCode } = activityCodes({ title: 'Project export started', detail: 'Including: database, auth, storage, config' });
    expect(detailCode?.nested?.parts.nested?.rest.nested?.rest.nested?.rest).toEqual({ code: 'ACTIVITY_PART_CONFIG' });
  });

  it('reads the rows of earlier versions', () => {
    const says = (title: string, detail: string) => {
      const { titleCode, detailCode } = activityCodes({ title, detail });
      return [titleCode?.code, detailCode?.code];
    };
    expect(says('Project put to sleep', 'No requests for 60 days. The database, files and users are untouched; reactivating the project from the dashboard brings it back as it was.'))
      .toEqual(['ACTIVITY_PROJECT_DEACTIVATED', 'ACTIVITY_DEACTIVATED_IDLE']);
    expect(says('Project woken by a request', 'It was asleep after a long quiet spell and a request arrived, so it was brought back. Nothing was lost while it slept.'))
      .toEqual(['ACTIVITY_PROJECT_ACTIVATED_BY_REQUEST', 'ACTIVITY_ACTIVATED_BY_REQUEST_DETAIL']);
    expect(says('Idle warning sent', 'No requests for 50 days; the project sleeps in 10 unless it is used.')).toEqual(['ACTIVITY_IDLE_WARNING', 'ACTIVITY_IDLE_WARNING_DETAIL']);
    expect(says('Data import: a.csv', '1,000 rows into "public"."todos" — 0 bad rows.')).toEqual(['ACTIVITY_DATA_IMPORTED', 'ACTIVITY_ROWS_IMPORTED']);
    expect(says('Authentication realm repaired', 'Realm "p-1" was re-provisioned')).toEqual(['ACTIVITY_REALM_REPAIRED', 'ACTIVITY_REALM_SET_UP_AGAIN']);
  });

  it('leaves what a user or another program wrote as it is, also when it reads like one of our lines', () => {
    expect(activityCodes({ title: 'Project moved to trash', detail: 'Public bucket' })).toEqual({ titleCode: { code: 'ACTIVITY_PROJECT_TRASHED' } });
    expect(activityCodes({ title: 'SQL execution failed', detail: 'via MCP — relation "x" does not exist' }).detailCode).toBeUndefined();
    expect(activityCodes({ title: 'Flow created: Appwrite migration failed' }).titleCode).toEqual({
      code: 'ACTIVITY_FLOW_CREATED',
      params: { flow: 'Appwrite migration failed' },
    });
    for (const title of ['Something a later version writes', 'Our migration failed', '', 'x'.repeat(9_000)]) expect(activityCodes({ title, detail: 'via MCP' })).toEqual({});
    expect(activityCodes({ title: 'Data import failed: a.csv', detail: 'duplicate key value violates unique constraint "todos_pkey"' }).detailCode).toBeUndefined();
  });

  it('gives titles that share a code the same details', () => {
    const byCode = new Map<string, unknown>();
    for (const [code, , details] of ACTIVITY_TEXTS) {
      if (byCode.has(code)) expect(byCode.get(code)).toEqual(details);
      byCode.set(code, details);
    }
  });

  it('reads the largest page of the log quickly', () => {
    const titles = found500();
    const started = performance.now();
    for (const row of titles) activityCodes(row);
    // 1 to 9 ms on a laptop; the limit only catches a reader that has become slow by an order of magnitude.
    expect(performance.now() - started).toBeLessThan(150);
  });
});

/** 500 rows, a full page: common ones, one that no template knows, and a long one made to be hard to read. */
function found500() {
  const some = [
    { title: 'SQL executed (7 rows, 4ms)', detail: 'select * from todos where id = 1' },
    { title: 'Storage object uploaded: uploads', detail: 'a/b/c.png' },
    { title: 'Message added', detail: null },
    { title: 'A title of a later version', detail: 'x' },
    { title: 'Storage bucket created: a', detail: 'max 5 MB; '.repeat(390) },
  ];
  return Array.from({ length: 500 }, (_, i) => some[i % some.length]);
}
