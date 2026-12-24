import { BRANCH_NOT_COPIED, RECOVERY_FAILED } from './activity-texts';
import {
  ACCOUNT_EXPORT_TEXTS,
  BLUEPRINT_TEXTS,
  BRANCH_COPY_TEXTS,
  EMBEDDING_TEXTS,
  FLOW_TEXTS,
  FUNCTION_TEXTS,
  INTEGRATION_TEXTS,
  KEY_REPAIR_TEXTS,
  PLAN_TEXTS,
  REALM_REPAIR_TEXTS,
  RECOVERY_PROGRESS,
  SETUP_TEXTS,
  SQL_CHECK_TEXTS,
} from './screen-texts';
import { textCode, textCodeIn, type TextCode, type TextCodes } from './text-codes';

/** The lookups of screen-texts.ts: the code of a line of one screen, or null for a line that is not ours. */
export type ReadCode = (text: unknown) => TextCode | null;

export const setupErrorCode = textCodeIn(SETUP_TEXTS);
/** What a branch says about its copy. A branch whose setup failed has the reason of the setup there. */
export const branchSyncCode = textCodeIn([...BRANCH_NOT_COPIED, ...BRANCH_COPY_TEXTS, ...SETUP_TEXTS]);
export const recoveryMessageCode = textCodeIn([...RECOVERY_PROGRESS, ...RECOVERY_FAILED]);
export const flowRunCode = textCodeIn(FLOW_TEXTS);
export const functionErrorCode = textCodeIn(FUNCTION_TEXTS);
export const embeddingStatusCode = textCodeIn(EMBEDDING_TEXTS);
export const sqlCheckCode = textCodeIn(SQL_CHECK_TEXTS);
export const integrationNoticeCode = textCodeIn(INTEGRATION_TEXTS);
export const accountExportCode = textCodeIn(ACCOUNT_EXPORT_TEXTS);
const keyRepairText = textCodeIn(KEY_REPAIR_TEXTS);
export const keyRepairCode: ReadCode = (text) => keyRepairText(text) ?? textCode(text);
const planCode = textCodeIn(PLAN_TEXTS);
const blueprintCode = textCodeIn(BLUEPRINT_TEXTS);
const realmRepairCode = textCodeIn(REALM_REPAIR_TEXTS);

/** `{ [name]: code }` to spread beside a text of an answer; nothing when the text has no code. */
export function codeBeside<K extends string>(name: K, read: ReadCode, text: unknown): { [P in K]?: TextCode } {
  const code = read(text);
  return (code ? { [name]: code } : {}) as { [P in K]?: TextCode };
}

/** `textCodes` for a list of lines, by the English line. */
export function codesOf(lines: readonly unknown[] | null | undefined, read: ReadCode): { textCodes?: TextCodes } {
  const textCodes: TextCodes = {};
  for (const line of lines ?? []) {
    const code = read(line);
    if (code) textCodes[line as string] = code;
  }
  return Object.keys(textCodes).length ? { textCodes } : {};
}

export const blueprintCodes = (lines: readonly string[] | null | undefined) => codesOf(lines, blueprintCode);
export const realmRepairCodes = (problems: readonly string[]) => codesOf(problems, realmRepairCode);

const isDoc = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** A migration as the API answers it: `detailCode` beside the `detail` of every change in its plan. */
export function withPlanCodes<M>(migration: M): M {
  if (!isDoc(migration) || !isDoc(migration.plan) || !Array.isArray(migration.plan.changes)) return migration;
  const changes = migration.plan.changes.map((c) => (isDoc(c) ? { ...c, ...codeBeside('detailCode', planCode, c.detail) } : c));
  return { ...migration, plan: { ...migration.plan, changes } } as M;
}

/** A blueprint as the API answers it: `textCodes` for the warnings of its data model. */
export function withBlueprintCodes<B>(blueprint: B): B {
  if (!isDoc(blueprint) || !isDoc(blueprint.dataModel)) return blueprint;
  return { ...blueprint, ...blueprintCodes(blueprint.dataModel.warnings as string[]) } as B;
}

type FlowStep = { type?: unknown; detail?: unknown };
/**
 * A flow run as the API answers it: `errorCode` beside its error, `detailCode` beside the detail of every step. The
 * detail of a `log` step is the customer's own text and gets none.
 */
export function withFlowRunCodes<R>(run: R): R {
  if (!isDoc(run)) return run;
  const step = (s: FlowStep) => (isDoc(s) && s.type !== 'log' ? { ...s, ...codeBeside('detailCode', flowRunCode, s.detail) } : s);
  return {
    ...run,
    ...codeBeside('errorCode', flowRunCode, run.error),
    ...(Array.isArray(run.result) ? { result: run.result.map(step) } : {}),
  } as R;
}
