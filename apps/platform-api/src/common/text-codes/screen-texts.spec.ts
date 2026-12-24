import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as ts from 'typescript';
import { examples, texts } from '../../../test/source-texts';
import { diffDataModels } from '../../modules/migrations/migration-diff';
import { publicProvisioning } from '../../modules/projects/project-provisioning-state';
import { previewBranchOf } from '../../modules/projects/branches/preview-branch';
import { activityCodes, type TextCode } from './text-codes';
import { rootAlertCode, withInsightCodes } from './console-texts';
import {
  branchSyncCode,
  codesOf,
  flowRunCode,
  functionErrorCode,
  keyRepairCode,
  realmRepairCodes,
  recoveryMessageCode,
  setupErrorCode,
  sqlCheckCode,
  withBlueprintCodes,
  withFlowRunCodes,
  withPlanCodes,
} from './screen-text-codes';
import * as SCREENS from './screen-texts';
import type { ScreenTexts } from './screen-texts';

const MODULES = join(__dirname, '../../modules');
const MESSAGES = join(__dirname, '../../../../admin-ui/messages/en');

/** The services that write the lines of each table. */
const WRITERS: Record<keyof typeof SCREENS, string[]> = {
  SETUP_TEXTS: ['projects/project-provisioning-state.ts', 'projects/projects.service.ts', 'projects/branches/project-branch.service.ts'],
  BRANCH_COPY_TEXTS: ['projects/branches/project-branch.service.ts'],
  PLAN_TEXTS: ['migrations/migration-diff.ts'],
  BLUEPRINT_TEXTS: ['blueprint/blueprint-builder.ts', 'blueprint/blueprint.service.ts', 'projects/collection.service.ts'],
  RECOVERY_PROGRESS: ['projects/project-pitr.service.ts', 'projects/pitr-restore-jobs.service.ts', 'projects/pitr-cluster/pitr-cluster.service.ts'],
  KEY_REPAIR_TEXTS: ['projects/supabase-import-keys.service.ts'],
  FLOW_TEXTS: ['flows/flows.service.ts', 'flows/flow-execute.processor.ts', 'flows/flow-url-guard.ts', 'flows/flow-template.ts'],
  FUNCTION_TEXTS: [
    'edge-functions/function-schedules.service.ts',
    'edge-functions/function-events.service.ts',
    'edge-functions/function-alerts.service.ts',
    'edge-functions/functions-gateway.service.ts',
    'edge-functions/edge-functions-gates.service.ts',
    'flows/flow-url-guard.ts',
  ],
  EMBEDDING_TEXTS: ['tenant-embedding/tenant-embedding.service.ts', 'data-engine/data-vector-embedder.service.ts'],
  SQL_CHECK_TEXTS: ['ai/ai-sql-validator.service.ts'],
  REALM_REPAIR_TEXTS: ['projects/project-auth.controller.ts', 'auth/keycloak-admin.service.ts'],
  INTEGRATION_TEXTS: ['integrations/integrations.service.ts'],
  ACCOUNT_EXPORT_TEXTS: ['account-export/account-export.service.ts'],
  ROOT_ALERT_TEXTS: ['observability/observability.service.ts', 'projects/backups/backup-verification.service.ts'],
  FUNCTION_SIGNAL_TEXTS: ['edge-functions/functions-root.service.ts'],
  PROBE_TEXTS: ['platform-status/probe-runner.ts'],
  INSIGHT_TEXTS: ['marketing-insights/marketing-insights.service.ts', 'billing/billing.controller.ts'],
  QUICKBOOKS_TEXTS: ['quickbooks/quickbooks.service.ts'],
};

/** Lines a service puts together from pieces that are no text of their own in its source: what stands there instead. */
const IN_PIECES: Record<string, string[]> = {
  'Project setup failed: unknown error': ['Project setup failed: ', 'unknown error'],
  'action {number#} ({type}) was answered with HTTP {status#}': ['action {', ' was answered with HTTP {'],
  'action {number#} ({type}) failed': ['action {', ' failed'],
  'Project "{project}" (id {id}): {result} (verification {verification})': ['Project{name} (id {', ' (verification {'],
};
const REPEATED = ' Repeated within the last hour; every action is in the audit log.';

/** The words of a line that must stand in the source: everything between the slots, without choices. */
const words = (text: string) =>
  text
    .split(/\{\w+(?:#|%|@!|@|:[^{}]+)?\}/)
    .map((part) => part.trim())
    .filter((part) => /[a-z]{3}/i.test(part));

/** The texts of a file as they read at run time, with every value as a gap. Strings joined with `+` are one text. */
function written(file: string): string[] {
  const src = ts.createSourceFile(file, readFileSync(join(MODULES, file), 'utf8'), ts.ScriptTarget.ES2022, true);
  const out: string[] = [];
  const visit = (node: ts.Node) => {
    const isText = ts.isStringLiteralLike(node) || ts.isTemplateExpression(node) || (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken);
    if (isText) out.push(...texts(node as ts.Expression));
    ts.forEachChild(node, visit);
  };
  visit(src);
  return out;
}

describe('the lines of the screens', () => {
  it.each(Object.entries(SCREENS) as Array<[keyof typeof SCREENS, ScreenTexts]>)('%s: every line is one the service still writes', (name, table) => {
    const source = WRITERS[name].flatMap(written);
    const gone = table.filter(([, text]) => {
      const parts = IN_PIECES[text] ?? (text.endsWith(REPEATED) ? [...words(text.slice(0, -REPEATED.length)), REPEATED] : words(text));
      return parts.length > 0 && !parts.every((part) => source.some((s) => s.includes(part)));
    });
    expect(gone.map(([, text]) => text)).toEqual([]);
  });

  it('has a text for every code in the dashboard, with the same values', () => {
    const read = (file: string): Record<string, string> => JSON.parse(readFileSync(join(MESSAGES, file), 'utf8'));
    const catalog = { ...read('serverErrors.json'), ...read('serverTexts.json') };
    const names = (text: string, pattern: RegExp) => new Set([...text.matchAll(pattern)].map((m) => m[1]));
    const wrong: string[] = [];
    for (const [code, text] of Object.values(SCREENS).flat()) {
      if (typeof catalog[code] !== 'string') wrong.push(`${code}: no text`);
      const sent = names(text, /\{(\w+)(?:#|%|@!|@|:[^{}]+)?\}/g);
      for (const used of names(catalog[code] ?? '', /\{(\w+)(?=[,}])/g)) if (!sent.has(used)) wrong.push(`${code}: {${used}} is not in "${text}"`);
    }
    expect(wrong).toEqual([]);
  });

  it('has a code for every progress line of a restore', () => {
    const lines: string[] = [];
    for (const file of WRITERS.RECOVERY_PROGRESS) {
      const src = ts.createSourceFile(file, readFileSync(join(MODULES, file), 'utf8'), ts.ScriptTarget.ES2022, true);
      const visit = (node: ts.Node) => {
        if (ts.isCallExpression(node) && /\.phase$/.test(node.expression.getText(src)) && node.arguments[1]) lines.push(...texts(node.arguments[1]));
        ts.forEachChild(node, visit);
      };
      visit(src);
    }
    expect(lines.length).toBeGreaterThan(10);
    expect(lines.filter((line) => !recoveryMessageCode(line))).toEqual([]);
  });

  it('has a code for every error a call of a function is stored with', () => {
    const missing: string[] = [];
    let found = 0;
    for (const file of ['edge-functions/functions-gateway.service.ts', 'edge-functions/function-schedules.service.ts', 'edge-functions/function-events.service.ts']) {
      const src = ts.createSourceFile(file, readFileSync(join(MODULES, file), 'utf8'), ts.ScriptTarget.ES2022, true);
      const visit = (node: ts.Node) => {
        if (ts.isPropertyAssignment(node) && /^(error|lastError)$/.test(node.name.getText(src))) {
          for (const text of texts(node.initializer)) {
            if (!/[a-z]{3} [a-z]/i.test(text.replace(/\{.*?\}/g, ''))) continue;
            found++;
            if (![...examples(text, ['7', 'abc'])].some((e) => functionErrorCode(e))) missing.push(text);
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(src);
    }
    expect(found).toBeGreaterThan(12);
    expect(missing).toEqual([]);
  });
});

/** Codes only, nested ones in brackets. */
const outline = (code: TextCode | null): string =>
  !code ? 'none' : code.code + (code.nested ? `(${Object.entries(code.nested).map(([k, v]) => `${k}: ${outline(v)}`).join(', ')})` : '');

describe('a preview branch', () => {
  const REST = 'Auth users, storage, flows and realtime settings are never copied.';
  const EXTENSIONS = `Partial copy: extension "a" is not installable in a branch; extension "b" could not be created (permission denied (x)); extensions (c, d) could not be created: timeout; expired. Objects that depend on those extensions were not copied. ${REST}`;
  const ERRORS = `Partial copy: some objects were not copied (relation "x" does not exist; type "y" does not exist; and 3 more). Objects that depend on an extension missing in the branch are skipped. ${REST}`;
  const RLS = 'RLS bootstrap re-apply failed: connection refused; retry';

  it('reads each note about the copy, and several joined into one', () => {
    expect(outline(branchSyncCode(EXTENSIONS))).toBe(
      'ACTIVITY_BRANCH_COPY_EXTENSIONS(errors: BRANCH_EXTENSION_UNSUPPORTED_MORE(rest: BRANCH_EXTENSION_FAILED_MORE(rest: BRANCH_EXTENSIONS_FAILED)))',
    );
    expect(branchSyncCode(ERRORS)).toEqual({
      code: 'ACTIVITY_BRANCH_COPY_ERRORS_MORE',
      params: { errors: 'relation "x" does not exist; type "y" does not exist', more: 3 },
    });
    expect(outline(branchSyncCode([ERRORS, RLS].join('; ')))).toBe('BRANCH_COPY_NOTES(first: ACTIVITY_BRANCH_COPY_ERRORS_MORE, rest: ACTIVITY_BRANCH_RLS_FAILED)');
    const all = branchSyncCode([EXTENSIONS, ERRORS, RLS].join('; '));
    expect(all?.nested?.first.code).toBe('ACTIVITY_BRANCH_COPY_EXTENSIONS');
    expect(outline(all?.nested?.rest ?? null)).toBe('BRANCH_COPY_NOTES(first: ACTIVITY_BRANCH_COPY_ERRORS_MORE, rest: ACTIVITY_BRANCH_RLS_FAILED)');
  });

  it('has the same codes in the activity log', () => {
    const row = { title: 'Preview branch populated partially', detail: [ERRORS, RLS].join('; ') };
    expect(activityCodes(row).detailCode?.code).toBe('BRANCH_COPY_NOTES');
  });

  it('sends the code beside the English text, and none for the message of a database', () => {
    const row = { parentProjectId: 'p', branchName: 'dev', branchSyncStatus: 'failed' };
    const interrupted = 'The copy was interrupted by a platform update. Reset the branch to copy it again.';
    expect(previewBranchOf({ ...row, branchSyncError: interrupted })).toMatchObject({ syncError: interrupted, syncErrorCode: { code: 'BRANCH_COPY_INTERRUPTED' } });
    expect(previewBranchOf({ ...row, branchSyncError: 'permission denied for schema x' })).not.toHaveProperty('syncErrorCode');
    expect(previewBranchOf({ ...row, branchSyncError: null })).not.toHaveProperty('syncErrorCode');
  });
});

describe('the setup of a project', () => {
  it('reads the reason, and the note a reset adds to it', () => {
    const note = 'The previous "dev" is in the trash and can be restored for 24 hours.';
    const late =
      'Branch setup did not finish within 5 minute(s) (still running: database, api). Its database and auth realm are being removed; retry or delete the branch once the server has finished that (at most 10 minutes).';
    expect(setupErrorCode('Project setup failed: role "x" already exists')).toEqual({ code: 'SETUP_FAILED_REASON', params: { reason: 'role "x" already exists' } });
    expect(outline(setupErrorCode(`${late} ${note}`))).toBe(
      'SETUP_FAILED_IN_TRASH(reason: SETUP_BRANCH_TIMED_OUT_RUNNING(steps: ACTIVITY_LIST(first: SETUP_STEP_DATABASE, rest: SETUP_STEP_API)))',
    );
    expect(publicProvisioning({ status: 'FAILED' })).toMatchObject({ error: 'Project setup failed', errorCode: { code: 'SETUP_FAILED' } });
    expect(publicProvisioning({ status: 'ACTIVE' })).not.toHaveProperty('errorCode');
  });
});

describe('a blueprint and its migrations', () => {
  const column = (name: string, type: string) => ({ name, label: name, type, nullable: true });
  const table = (name: string, columns: unknown[], primaryKey?: string) => ({ name, label: name, columns, ...(primaryKey ? { primaryKey } : {}) });
  const diff = (from: unknown[], to: unknown[], links: [unknown[], unknown[]] = [[], []]) =>
    diffDataModels({ tables: from, relationships: links[0] } as never, { tables: to, relationships: links[1] } as never);

  it('has a code for every change, with the data loss in it', () => {
    const plans = [
      diff([table('old', [column('a', 'TEXT')])], [table('new', [column('a', 'TEXT')])]),
      diff([table('t', [column('a', 'TEXT'), column('b', 'TEXT')])], [table('t', [column('a', 'INTEGER'), column('c', 'TEXT')])]),
      diff([table('t', [column('a', 'TEXT')])], [table('t', [column('a', 'TEXT')], 'a')]),
      diff([table('t', [column('a', 'TEXT')], 'a')], [table('t', [column('a', 'TEXT')])]),
    ];
    const changes = plans.flatMap((plan) => withPlanCodes({ id: 'm', plan }).plan.changes as Array<{ detail: string; detailCode?: TextCode }>);
    expect(changes.length).toBeGreaterThanOrEqual(7);
    expect(changes.filter((c) => !c.detailCode).map((c) => c.detail)).toEqual([]);
    expect(changes.find((c) => c.detail === 'Drop table "old" (data loss)')?.detailCode).toEqual({ code: 'PLAN_DROP_TABLE', params: { table: 'old' } });
  });

  it('leaves the stored plan alone', () => {
    const stored = { id: 'm', plan: { changes: [{ kind: 'drop_table', detail: 'Drop table "x" (data loss)' }] } };
    const copy = structuredClone(stored);
    withPlanCodes(stored);
    expect(stored).toEqual(copy);
    expect(withPlanCodes({ id: 'm', plan: null })).toEqual({ id: 'm', plan: null });
  });

  it('adds codes for the warnings of a data model', () => {
    const line = 'orders: column "id" is a system column (id) and was renamed to id_1';
    expect(withBlueprintCodes({ id: 'b', dataModel: { tables: [], warnings: [line, 'typed by hand'] } })).toMatchObject({
      textCodes: { [line]: { code: 'BLUEPRINT_COLUMN_RENAMED', params: { table: 'orders', column: 'id', name: 'id', renamed: 'id_1' } } },
    });
    expect(withBlueprintCodes({ id: 'b', dataModel: { tables: [] } })).not.toHaveProperty('textCodes');
  });
});

describe('a flow run', () => {
  it('has codes for its error and its steps, never for what the customer logs', () => {
    const run = {
      id: 'r',
      error: 'action 2 (http.request) was answered with HTTP 503',
      result: [
        { type: 'log', ok: true, detail: 'missing url' },
        { type: 'http.request', ok: false, detail: 'missing url' },
        { type: 'sql.read', ok: false, detail: 'relation "x" does not exist' },
      ],
    };
    const [log, http, sql] = withFlowRunCodes(run).result as Array<{ detailCode?: TextCode }>;
    expect(withFlowRunCodes(run)).toMatchObject({ errorCode: { code: 'FLOW_ACTION_ANSWERED', params: { number: 2, type: 'http.request', status: 503 } } });
    expect(log).toEqual(run.result[0]);
    expect(http.detailCode).toEqual({ code: 'FLOW_URL_MISSING' });
    expect(sql).toEqual(run.result[2]);
    expect(flowRunCode('The value of {{input.id}} cannot be used in the URL path')).toEqual({ code: 'FLOW_PATH_VALUE', params: { path: '{{input.id}}' } });
    expect(activityCodes({ title: 'Flow run failed: nightly (r)', detail: 'The project was deleted.' }).detailCode?.code).toBe('FLOW_PROJECT_DELETED');
  });
});

describe('other screens', () => {
  it('a restore: progress, result and reason', () => {
    expect(recoveryMessageCode('Database recovered to 2026-12-01T10:00:00.000Z. To undo it, recover to 2026-12-02T09:00:00.000Z (just before this restore started). A copy of the previous database is also kept for 7 days.')).toEqual({
      code: 'RECOVERY_DONE_UNDO',
      params: { time: '2026-12-01T10:00:00.000Z', before: '2026-12-02T09:00:00.000Z', days: 7 },
    });
    expect(outline(recoveryMessageCode('The recovery workspace could not be started. Your database was not changed. Our team has been notified.'))).toBe(
      'RECOVERY_UNCHANGED_NOTIFIED(reason: RECOVERY_WORKSPACE_FAILED)',
    );
  });

  it('a key repair keeps the codes the import already had', () => {
    expect(keyRepairCode('missing here: a, b')?.code).toBe('KEY_COLUMNS_MISSING');
    expect(keyRepairCode('unsupported table name')?.code).toBe('KEY_TABLE_NAME');
    expect(keyRepairCode('permission denied')).toBeNull();
  });

  it('an SQL check quotes what PostgreSQL said', () => {
    expect(sqlCheckCode('Statement 2 (line 4): relation "x" does not exist')).toEqual({ code: 'SQL_CHECK_STATEMENT_LINE', params: { number: 2, line: 4, error: 'relation "x" does not exist' } });
    expect(outline(sqlCheckCode('1 of 2 statements checked; VACUUM statements are not checked before they run.'))).toBe('SQL_CHECK_SOME_COMMAND');
    expect(outline(sqlCheckCode('1 of 2 statements checked; The check timed out; it is checked when it runs.'))).toBe('SQL_CHECK_SOME(rest: SQL_CHECK_TIMED_OUT)');
    expect(sqlCheckCode('syntax error at or near "x"')).toBeNull();
  });

  it('a repair of the sign-in names what is left', () => {
    const { textCodes } = realmRepairCodes(['social sign-in: user profile: timeout', 'github sign-in', 'web-app hardening: 403']);
    expect(Object.values(textCodes ?? {}).map(outline)).toEqual(['REALM_SOCIAL(problem: REALM_USER_PROFILE)', 'REALM_PROVIDER', 'REALM_HARDENING']);
    expect(realmRepairCodes([])).toEqual({});
    expect(codesOf(null, flowRunCode)).toEqual({});
  });

  it('a ROOT alert: who, what, and the restore check in it', () => {
    const id = '9f8e7d6c-0000-4000-8000-000000000000';
    expect(rootAlertCode(`AUTH_USER_DEACTIVATED — by Unknown user (${id}) on Ada (ada@example.com) (${id}). If this was not planned, open the audit log entry and review the actor's role and sessions.`)).toEqual({
      code: 'ROOT_ALERT_ACTION_DETAIL',
      params: { action: 'AUTH_USER_DEACTIVATED', actor: 'Unknown user', id, resource: `Ada (ada@example.com) (${id})` },
      nested: { actor: { code: 'ROOT_ALERT_UNKNOWN_USER' } },
    });
    expect(outline(rootAlertCode(`Project "Shop" (id ${id}): 12 table(s) restored, 12 count(s) compared, 1 missing (verification ${id})`))).toBe('ROOT_ALERT_BACKUP_DETAIL(result: DRILL_RESULT)');
    expect(rootAlertCode('A payment failed')).toBeNull();
  });

  it('a traffic answer: what is not set up, and nothing for the message of the provider', () => {
    const hint = 'Set GITHUB_INSIGHTS_TOKEN (a PAT with repo scope) to enable clones, views and referrers.';
    expect(withInsightCodes({ github: { clonesHint: hint } })).toEqual({ github: { clonesHint: hint }, textCodes: { [hint]: { code: 'INSIGHT_GITHUB_NEEDS_TOKEN' } } });
    expect(withInsightCodes({ error: 'invalid_grant' })).toEqual({ error: 'invalid_grant' });
  });
});
