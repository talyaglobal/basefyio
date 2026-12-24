import { migrationRefusal } from '../../modules/source-migration/migration-error-codes';
import { ACTIVITY_TEXTS, type ActivityDetails } from './activity-texts';
import { JOB_FAILURES } from './job-failures';
import { SERVER_TEXTS } from './texts';

/** The machine-readable form of an English line: what it says (`code`) and the values in it (`params`). */
export interface TextCode {
  code: string;
  params?: Record<string, string | number>;
  /** A param that is itself a line with a code, by param name. `params` holds its English text. */
  nested?: Record<string, TextCode>;
}

/** Codes by English line, sent beside the lines of a report. A line without a code is absent. */
export type TextCodes = Record<string, TextCode>;

/** Longer lines are not looked at: every line of the reports is far shorter. */
const MAX_TEXT = 4_000;
/** Four: "Including: database, auth, storage, config" is a list in a list. The dashboard reads as deep. */
const MAX_NESTING = 4;
/** Most lines of one report that get a code. */
const MAX_CODES = 2_000;

type Kind = 'text' | 'number' | 'bytes' | 'nested' | 'line' | 'choice';
interface Slot {
  name: string;
  kind: Kind;
  /** The words a `choice` can be, each with what is sent for it. */
  words?: Map<string, string>;
}
interface Template {
  code: string;
  /** literals[0] slot[0] literals[1] slot[1] ... literals[n] */
  literals: string[];
  slots: Slot[];
}

const KINDS: Record<string, Kind> = { '': 'text', '#': 'number', '%': 'bytes', '@': 'nested', '@!': 'line' };

/** `a|id=some words` */
const words = (list: string) =>
  new Map(
    list.split('|').map((word) => {
      const at = word.indexOf('=');
      return at < 0 ? [word, word] : [word.slice(at + 1), word.slice(0, at)];
    }),
  );

function compile([code, text]: readonly [string, string, ...unknown[]]): Template {
  const literals: string[] = [];
  const slots: Slot[] = [];
  let from = 0;
  for (const m of text.matchAll(/\{(\w+)(?:(#|%|@!|@)?|:([^{}]+))\}/g)) {
    literals.push(text.slice(from, m.index));
    slots.push(m[3] ? { name: m[1], kind: 'choice', words: words(m[3]) } : { name: m[1], kind: KINDS[m[2] ?? ''] });
    from = m.index! + m[0].length;
  }
  literals.push(text.slice(from));
  return { code, literals, slots };
}

/** The most specific line first: `Table "x": the source stopped ...` before `Table "x": <any error>`. */
const bySpecificity = (texts: readonly (readonly [string, string, ...unknown[]])[]) =>
  texts.map(compile).sort((a, b) => b.literals.join('').length - a.literals.join('').length);
const REPORT_TEXTS = bySpecificity(SERVER_TEXTS);
const FAILURE_TEXTS = bySpecificity(JOB_FAILURES);

const UNITS: Record<string, number> = { B: 1, bytes: 1, KB: 1024, kB: 1024, MB: 1024 ** 2, GB: 1024 ** 3, TB: 1024 ** 4 };

function readValue({ kind, words }: Slot, raw: string, depth: number, within: Template[]): { value: string | number; nested?: TextCode } | null {
  if (kind === 'choice') {
    const value = words!.get(raw);
    return value === undefined ? null : { value };
  }
  if (kind === 'number') return /^\d+$|^\d{1,3}(,\d{3})+$/.test(raw) ? { value: Number(raw.replace(/,/g, '')) } : null;
  if (kind === 'bytes') {
    const m = /^(\d+(?:\.\d+)?) ?([A-Za-z]+)$/.exec(raw);
    const unit = m && Object.prototype.hasOwnProperty.call(UNITS, m[2]) ? UNITS[m[2]] : 0;
    return unit ? { value: Math.round(Number(m![1]) * unit) } : null;
  }
  if (!raw) return null;
  if (kind === 'text') return { value: raw };
  // A line quoted inside another one can have lost its full stop.
  const nested = depth < MAX_NESTING ? (find(raw, depth + 1, within) ?? find(`${raw}.`, depth + 1, within)) : null;
  if (!nested && kind === 'line') return null;
  return nested ? { value: raw, nested } : { value: raw };
}

/** Literal by literal from the left, so the work stays linear in the length of the line. */
function match(t: Template, text: string, depth: number, within: Template[]): TextCode | null {
  if (!text.startsWith(t.literals[0])) return null;
  let at = t.literals[0].length;
  if (!t.slots.length) return at === text.length ? { code: t.code } : null;
  const params: Record<string, string | number> = {};
  const nested: Record<string, TextCode> = {};
  for (let i = 0; i < t.slots.length; i++) {
    const { name } = t.slots[i];
    const next = t.literals[i + 1];
    const last = i === t.slots.length - 1;
    const end = last ? (text.endsWith(next) ? text.length - next.length : -1) : text.indexOf(next, at);
    if (end < at) return null;
    const read = readValue(t.slots[i], text.slice(at, end), depth, within);
    if (!read) return null;
    if (Object.prototype.hasOwnProperty.call(params, name) && params[name] !== read.value) return null;
    params[name] = read.value;
    if (read.nested) nested[name] = read.nested;
    at = end + next.length;
  }
  return { code: t.code, params, ...(Object.keys(nested).length ? { nested } : {}) };
}

function find(text: string, depth: number, within: Template[]): TextCode | null {
  for (const t of within) {
    const hit = match(t, text, depth, within);
    if (hit) return hit;
  }
  if (within !== FAILURE_TEXTS) return null;
  // What a source check answers a request with can also end a job.
  const refusal = migrationRefusal(text);
  return typeof refusal === 'string' ? null : { code: refusal.code };
}

/** Looks lines up in a table of its own (console-texts.ts), so that they are never mixed with those of a report. */
export function textCodeIn(texts: typeof SERVER_TEXTS): (text: unknown) => TextCode | null {
  const within = bySpecificity(texts);
  return (text) => (typeof text !== 'string' || !text || text.length > MAX_TEXT ? null : find(text, 0, within));
}

/** The code and values of a line the API wrote, or null for a line without a code (an error of another program). */
export function textCode(text: unknown): TextCode | null {
  if (typeof text !== 'string' || !text || text.length > MAX_TEXT) return null;
  return find(text, 0, REPORT_TEXTS);
}

/** The code and values of why a job stopped, or null for an error of another program (a database, a storage). */
export function jobFailureCode(reason: unknown): TextCode | null {
  if (typeof reason !== 'string' || !reason || reason.length > MAX_TEXT) return null;
  return find(reason, 0, FAILURE_TEXTS);
}

const RESTORE_CHECK =
  /^(\d+) table\(s\) restored, (?:(\d+) count\(s\) compared|no dump-time counts in this archive)(?:, (\d+) missing)?(?:, (\d+) row-count mismatch\(es\))?(?:, (\d+) psql error\(s\))?$/;

/** What a restore check of a backup says: the counts of the restore, or one of the known lines. */
export function restoreCheckCode(result: string | null): TextCode | null {
  const counts = RESTORE_CHECK.exec(result ?? '');
  if (!counts) return textCode(result);
  const [, restored, compared, missing, mismatched, errors] = counts;
  return {
    code: 'DRILL_RESULT',
    params: {
      restored: Number(restored),
      counts: compared === undefined ? 'no' : 'yes',
      compared: Number(compared ?? 0),
      missing: Number(missing ?? 0),
      mismatched: Number(mismatched ?? 0),
      errors: Number(errors ?? 0),
    },
  };
}

const ACTIVITY_TITLES = bySpecificity(ACTIVITY_TEXTS);
type ReadDetail = (detail: string) => TextCode | null;
const readDetail = (details: ActivityDetails): ReadDetail => {
  if (details === 'failure') return jobFailureCode;
  if (details === 'check') return restoreCheckCode;
  const lines = bySpecificity(details);
  return (detail) => find(detail, 0, lines);
};
/** By the code of the title. Titles that share a code are one event in the words of two versions. */
const ACTIVITY_DETAILS = new Map(ACTIVITY_TEXTS.flatMap(([code, , details]) => (details ? [[code, readDetail(details)] as const] : [])));

/**
 * What a row of the activity log says (activity-texts.ts). Nothing for a title that is not surely ours, and no
 * `detailCode` for a detail that is a name, SQL or the message of another program: those are shown as they are.
 */
export function activityCodes(row: { title: string; detail?: string | null }): { titleCode?: TextCode; detailCode?: TextCode } {
  if (!row.title || row.title.length > MAX_TEXT) return {};
  const titleCode = find(row.title, 0, ACTIVITY_TITLES);
  if (!titleCode) return {};
  const { detail } = row;
  const detailCode = detail && detail.length <= MAX_TEXT ? ACTIVITY_DETAILS.get(titleCode.code)?.(detail) : null;
  return detailCode ? { titleCode, detailCode } : { titleCode };
}

export function textCodesOf(lines: Iterable<unknown>): TextCodes {
  const out: TextCodes = {};
  let left = MAX_CODES;
  for (const line of lines) {
    if (typeof line !== 'string' || Object.prototype.hasOwnProperty.call(out, line)) continue;
    if (left-- <= 0) break;
    const code = textCode(line);
    if (code) out[line] = code;
  }
  return out;
}

type Doc = Record<string, unknown>;
const isDoc = (v: unknown): v is Doc => !!v && typeof v === 'object' && !Array.isArray(v);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const field = (rows: unknown, name: string) => list(rows).map((r) => (isDoc(r) ? r[name] : undefined));

function* reportLines(doc: Doc): Generator<unknown> {
  yield* list(doc.warnings);
  yield doc.writeWarning;
  yield* field(doc.notMigrated, 'reason');
  yield* field(doc.tables, 'note');
  yield* field(doc.badRowsSample, 'reason');
  if (isDoc(doc.proposal)) {
    yield* field(doc.proposal.notMigrated, 'reason');
    yield* list(doc.proposal.notes);
  }
}

/**
 * A report (an import's result, a source's listing, a stored import log) with `textCodes` for the lines in it. The
 * lines themselves are untouched, and an old log gets its codes as well. Anything that is no report is returned as is.
 */
export function withTextCodes<T>(report: T): T {
  if (!isDoc(report)) return report;
  const textCodes = textCodesOf(reportLines(report));
  const lastSync = isDoc(report.lastSync) ? withTextCodes(report.lastSync) : undefined;
  if (!Object.keys(textCodes).length && !lastSync) return report;
  return { ...report, ...(lastSync ? { lastSync } : {}), ...(Object.keys(textCodes).length ? { textCodes } : {}) } as T;
}

/**
 * A job's status as the API answers it: `detailCode` beside the progress line, `failedCode` beside the reason it
 * stopped, `textCodes` in its reports.
 */
export function withJobTextCodes<T>(status: T): T {
  if (!isDoc(status)) return status;
  const out: Doc = { ...status, ...('result' in status ? { result: withTextCodes(status.result) } : {}) };
  const failedCode = jobFailureCode(status.failedReason);
  if (failedCode) out.failedCode = failedCode;
  if (isDoc(status.progress)) {
    const detailCode = textCode(status.progress.detail);
    out.progress = {
      ...status.progress,
      ...('progress' in status.progress ? { progress: withTextCodes(status.progress.progress) } : {}),
      ...(detailCode ? { detailCode } : {}),
    };
  }
  return out as T;
}
