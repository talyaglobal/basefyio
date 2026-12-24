/**
 * Several databases in one run (PostgreSQL, MySQL/MariaDB, SQL Server, MongoDB; Couchbase buckets). A basefyio project
 * holds one database and the server runs one migration per team at a time, so a run over several databases is a queue
 * kept by the browser: one new project per database, started one after the other. Each database is tested on its own
 * (the same validate call with its name), then started with every table (no table filter) or, for MongoDB and
 * Couchbase, with the server's proposal approved for every collection (documentBatchProposal), then followed until its
 * job ends; the next one starts only after that. A database that fails, is refused or needs a person's review is
 * recorded and the run goes on with the next.
 *
 * Nothing here talks to the server: the dialog passes the calls in (BatchDeps), so the order, the waits and the
 * bookkeeping are tested without a network.
 */
import type { Translator } from '@/lib/i18n/translator';
import type { ConsoleTranslator } from './migration-console';
import type { FirestoreCollectionInfo, ListedDatabase, MigrationProposal, NotMigratedEntry } from './types';
import {
  chooseDatabaseBlocker,
  databaseNoun,
  supportsBatch,
  type DatabaseChoice,
  type DatabaseListSource,
} from './migration-databases';
import { estimateCopySeconds } from './migration-tables';
import { approvedProposal, formatBytes, formatDuration, summarizeProposal, unitKey, type ProposalSummary } from './firestore-migration';

export { isDocumentBatch, supportsBatch, type BatchSource, type DocumentBatchSource } from './migration-databases';

/** What one entry of a run is called: a database, or a Couchbase bucket. */
export type BatchNoun = 'database' | 'bucket';

// ── The pick ────────────────────────────────────────────────────────────

/** Tick or untick one database. A name the list does not hold changes nothing. */
export function togglePicked(choice: DatabaseChoice, name: string, on: boolean): DatabaseChoice {
  if (!choice.databases.some((d) => d.name === name)) return choice;
  return setPickedMany(choice, [name], on);
}

/** "Select all" / "Clear" over the given names (the filtered list), keeping the list's order. */
export function setPickedMany(choice: DatabaseChoice, names: readonly string[], on: boolean): DatabaseChoice {
  const next = new Set(choice.pickedMany);
  for (const n of names) {
    if (on) next.add(n);
    else next.delete(n);
  }
  return { ...choice, pickedMany: choice.databases.filter((d) => next.has(d.name)).map((d) => d.name) };
}

/** The ticked databases, in the list's order. */
export function pickedDatabases(choice: DatabaseChoice): ListedDatabase[] {
  const on = new Set(choice.pickedMany);
  return choice.databases.filter((d) => on.has(d.name));
}

/**
 * The databases of a run over several: two or more ticked on a source that offers it, while no single database is
 * picked. Null otherwise (one ticked behaves as a single pick).
 */
export function batchDatabases(choice: DatabaseChoice | null, source: DatabaseListSource): ListedDatabase[] | null {
  if (!choice || choice.source !== source || !supportsBatch(source) || choice.picked !== null) return null;
  const picked = pickedDatabases(choice);
  return picked.length >= 2 ? picked : null;
}

/** The start blocker while the list waits: nothing ticked, one ticked (it is tested first), or a bad name prefix. */
export function batchPickBlocker(choice: DatabaseChoice, prefix: string, t: Translator<'migrationScreen.blockers'>): string {
  const n = choice.pickedMany.length;
  if (n === 0) return chooseDatabaseBlocker(choice.source, t);
  if (n === 1) return t('continueWith', { name: choice.pickedMany[0], noun: databaseNoun(choice.source) });
  const p = prefix.trim();
  if (p.length === 1) return t('nameTarget');
  return '';
}

export interface BatchEstimate {
  /** Sum of the listed sizes that are known. */
  bytes: number;
  /** Databases the server listed without a size. */
  unknown: number;
  /** The copy time of the known sizes, each database estimated as one copy (lib/migration-tables.ts). */
  seconds: number;
}

export function batchEstimate(databases: readonly ListedDatabase[]): BatchEstimate {
  const e: BatchEstimate = { bytes: 0, unknown: 0, seconds: 0 };
  for (const d of databases) {
    if (d.sizeBytes == null) {
      e.unknown++;
      continue;
    }
    e.bytes += d.sizeBytes;
    e.seconds += estimateCopySeconds({ tables: 0, rows: 0, rowsUnknown: 0, bytes: d.sizeBytes, bytesUnknown: 0 }) ?? 0;
  }
  return e;
}

/** "3 databases, 4.2 GB, about 18 min": the size and copy time the list knows of. */
export function batchSizeText(
  databases: readonly ListedDatabase[],
  t: Translator<'migration'>,
  noun: BatchNoun = 'database',
): string {
  const count = databases.length;
  const { bytes, unknown, seconds } = batchEstimate(databases);
  if (unknown >= count) return t('batchSize.unknown', { noun, count });
  const size = formatBytes(bytes);
  if (unknown > 0) return t('batchSize.partlyKnown', { noun, count, size, unknown });
  return seconds > 0 ? t('batchSize.copying', { noun, count, size, time: formatDuration(seconds, t) }) : t('batchSize.known', { noun, count, size });
}

// ── Project names ────────────────────────────────────────────────────────

/** The project name field's rules (create-project-dialog: required, 2 to 64 characters, trimmed). */
export const PROJECT_NAME_MIN = 2;
export const PROJECT_NAME_MAX = 64;

function cleanName(text: string): string {
  // Control characters and runs of white space have no place in a project name.
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * One project name per database: `<prefix>-<database>`, or the database name when no prefix is given. Names fit the
 * field's 2 to 64 characters and are unique, ignoring case, among themselves and the team's existing projects (the
 * server refuses a name the team already has): a clash gets `-2`, `-3`, ...
 */
export function batchProjectNames(prefix: string, databases: readonly string[], taken: readonly string[] = []): string[] {
  const used = new Set(taken.map((t) => t.trim().toLowerCase()));
  const base = cleanName(prefix);
  return databases.map((db) => {
    let name = cleanName(base ? `${base}-${db}` : db);
    if (name.length < PROJECT_NAME_MIN) name = `${name || 'db'}-db`;
    name = name.slice(0, PROJECT_NAME_MAX).trim();
    let candidate = name;
    for (let i = 2; used.has(candidate.toLowerCase()); i++) {
      const suffix = `-${i}`;
      candidate = `${name.slice(0, PROJECT_NAME_MAX - suffix.length).trim()}${suffix}`;
    }
    used.add(candidate.toLowerCase());
    return candidate;
  });
}

// ── MongoDB and Couchbase: the proposal, unreviewed ─────────────────────

/** The parts of a MongoDB or Couchbase validate answer that decide its proposal in a run over several. */
export interface DocumentSourceCheck {
  collections: readonly FirestoreCollectionInfo[];
  proposal: MigrationProposal;
  tooLarge: boolean;
  sizeBytes: number | null;
  maxSourceBytes: number | null;
}

export type DocumentBatchProposal =
  | { ok: true; proposal: MigrationProposal; summary: ProposalSummary }
  | { ok: false; reason: string };

/** "Not migrated" kinds that leave whole collections (or GridFS files) behind: the person would have to see them. */
const LEFT_OUT_DATA_KINDS = new Set(['collection', 'file bucket']);

/**
 * The proposal a MongoDB database or Couchbase bucket of a run over several starts with: exactly what the single
 * pick sends when every collection stays ticked and Approve is pressed (approvedProposal over all collections). It is
 * not used, and the entry fails with a reason, when a person would have to act on it first:
 * - the source is over the team's size limit (tooLarge, or the collections' estimated sizes add up past it): the single
 *   pick has the person untick collections, and the server would refuse the start anyway;
 * - whole collections would be left out (Couchbase collections that cannot be read without an index, MongoDB
 *   time-series collections, GridFS file buckets): only a person can accept losing them;
 * - the proposal does not match its collections (a unit that is not a collection, a target name used twice, a unit
 *   the listing does not hold): nothing is guessed.
 * What every database has (views, indexes, users, documents a sample found unfit) is not a reason: the console lists
 * it before the start, and the report after, as it does for a single pick.
 */
export function documentBatchProposal(
  check: DocumentSourceCheck,
  t: ConsoleTranslator,
  noun: BatchNoun = 'database',
  /** The reason of an entry in the language of the interface. */
  reasonOf: (entry: NotMigratedEntry) => string = (entry) => entry.reason,
): DocumentBatchProposal {
  const { collections, proposal } = check;
  const layout = (): DocumentBatchProposal => ({ ok: false, reason: t('batch.reviewLayout', { noun }) });
  const leftOut = proposal.notMigrated.filter((e) => LEFT_OUT_DATA_KINDS.has(e.kind) && (e.count > 0 || !!e.name || !!e.ids?.length));
  if (leftOut.length > 0) {
    const first = leftOut[0];
    const where = first.name || first.ids?.slice(0, 3).join(', ') || '';
    const what = `${where ? `${where}: ` : ''}${reasonOf(first).replace(/\.$/, '')}`;
    return { ok: false, reason: t('batch.reviewLeftOut', { noun, what }) };
  }
  const listed = new Set(collections.map((c) => c.unit));
  const sources = new Set<string>();
  const targets = new Set<string>();
  for (const u of proposal.units) {
    const target = u.target.toLowerCase();
    if ((u.as !== undefined && u.as !== 'collection') || !listed.has(u.source) || sources.has(u.source) || targets.has(target)) {
      return layout();
    }
    sources.add(u.source);
    targets.add(target);
  }
  if (proposal.target !== 'NOSQL' || sources.size !== listed.size) {
    return layout();
  }
  const known = collections.filter((c) => c.estimatedBytes != null);
  const bytes = known.reduce((n, c) => n + (c.estimatedBytes ?? 0), 0);
  const max = check.maxSourceBytes;
  if (check.tooLarge || (max != null && bytes > max)) {
    const size = formatBytes(check.sizeBytes ?? bytes);
    return {
      ok: false,
      reason:
        max != null
          ? t('batch.reviewTooLarge', { noun, size, limit: formatBytes(max) })
          : t('batch.reviewTooLargeNoLimit', { noun, size }),
    };
  }
  const all = new Set(collections.map((c) => unitKey(c.unit)));
  return { ok: true, proposal: approvedProposal(proposal, all), summary: summarizeProposal(proposal, collections, all) };
}

// ── The run ──────────────────────────────────────────────────────────────

export type BatchItemStatus = 'waiting' | 'validating' | 'running' | 'done' | 'failed' | 'cancelled';

export interface BatchItem {
  database: string;
  projectName: string;
  status: BatchItemStatus;
  /** Set once the start was accepted. */
  projectId?: string;
  jobId?: string;
  /** Redacted. */
  error?: string;
  /** What the item waits for right now (a busy server, a rate limit). */
  note?: string;
  percent: number;
  /** Warnings and failed tables a finished copy reported. */
  issues?: number;
}

export interface BatchState {
  items: BatchItem[];
  /** True once every item has an end (done, failed or cancelled). */
  finished: boolean;
}

export function newBatch(databases: readonly string[], projectNames: readonly string[]): BatchState {
  return {
    items: databases.map((database, i) => ({ database, projectName: projectNames[i] ?? database, status: 'waiting', percent: 0 })),
    finished: false,
  };
}

export function updateItem(state: BatchState, index: number, patch: Partial<BatchItem>): BatchState {
  return { ...state, items: state.items.map((it, i) => (i === index ? { ...it, ...patch } : it)) };
}

export interface BatchCounts {
  total: number;
  done: number;
  failed: number;
  cancelled: number;
  /** Not started yet. */
  waiting: number;
}

export function batchCounts(state: BatchState): BatchCounts {
  const c: BatchCounts = { total: state.items.length, done: 0, failed: 0, cancelled: 0, waiting: 0 };
  for (const it of state.items) {
    if (it.status === 'done') c.done++;
    else if (it.status === 'failed') c.failed++;
    else if (it.status === 'cancelled') c.cancelled++;
    else if (it.status === 'waiting') c.waiting++;
  }
  return c;
}

/** "2 of 5 done", with the failures and cancels when there are any. */
export function batchProgressText(state: BatchState, t: Translator<'migration.batchProgress'>): string {
  const c = batchCounts(state);
  const parts = [t('done', { done: c.done, total: c.total })];
  if (c.failed) parts.push(t('failed', { count: c.failed }));
  if (c.cancelled) parts.push(t('notRun', { count: c.cancelled }));
  return parts.join(' · ');
}

/** How a followed job ended. */
export type BatchJobEnd = { kind: 'completed'; issues: number } | { kind: 'failed'; error: string } | { kind: 'stopped' };

export interface BatchDeps {
  /**
   * Test the database with the run's connection; the number of tables (collections) it would copy, and a reason it
   * must not start (it needs a person's review). Throws when refused.
   */
  validate(database: string): Promise<{ tables: number; problem?: string }>;
  /** Start the copy of every table of the database into a new project with this name. Throws when refused. */
  start(database: string, projectName: string): Promise<{ jobId: string; projectId: string; projectName: string }>;
  /** Follow the job until it ends (or the run is stopped). */
  follow(jobId: string, index: number, onPercent: (percent: number) => void): Promise<BatchJobEnd>;
  onChange(state: BatchState): void;
  /** True once the person stopped the run. */
  stopped(): boolean;
  sleep(ms: number): Promise<void>;
  redact(text: string): string;
  /** The words of the notes and errors an entry keeps. */
  t: ConsoleTranslator;
  /** What the person reads of a refused request (default: the server's own words). */
  say?: (err: unknown) => string;
  /** What an entry is called in the notes (default "database"; Couchbase: "bucket"). */
  noun?: BatchNoun;
  /** What a database holds (default "tables"; MongoDB and Couchbase: "collections"). */
  unitsNoun?: 'tables' | 'collections';
}

/** The longest an item waits for a busy server before it counts as failed. */
export const MAX_WAIT_MS = 12 * 60 * 1000;

interface HttpLikeError {
  status?: unknown;
  message?: unknown;
}

/** The server's own words, or '' when it gave none. */
function messageOf(err: unknown): string {
  const m = (err as HttpLikeError | null)?.message;
  return typeof m === 'string' ? m : '';
}

/**
 * How long to wait before asking again, or null when the answer is final. The server answers 409 while the team's
 * previous migration still holds its lock (released a moment after its job ends), 429 for its rate limits (five
 * starts per person every ten minutes, ten connection checks a minute) and 503 while its slots are full. A limit
 * that lasts until tomorrow, any other answer and a request with no answer at all (it may have reached the server)
 * are final.
 */
export function retryDelayMs(err: unknown, waitedMs: number): number | null {
  if (waitedMs >= MAX_WAIT_MS) return null;
  const status = (err as HttpLikeError | null)?.status;
  const message = messageOf(err);
  if (status === 409 || status === 503) return 10_000;
  if (status === 429) {
    if (/tomorrow/i.test(message)) return null;
    return /10 minutes/i.test(message) ? 60_000 : 20_000;
  }
  return null;
}

async function withRetry<T>(fn: () => Promise<T>, deps: BatchDeps, onWait: (note: string) => void): Promise<T> {
  let waited = 0;
  for (;;) {
    try {
      return await fn();
    } catch (err) {
      const delay = deps.stopped() ? null : retryDelayMs(err, waited);
      if (delay == null) throw err;
      onWait(
        deps.t('batch.waiting', {
          message: deps.redact((deps.say ?? messageOf)(err) || deps.t('batch.refused')),
          seconds: Math.round(delay / 1000),
        }),
      );
      await deps.sleep(delay);
      waited += delay;
      if (deps.stopped()) throw err;
    }
  }
}

/** Run the queue: every item in order, one at a time; a failure is recorded and the next item starts. */
export async function runMigrationBatch(initial: BatchState, deps: BatchDeps): Promise<BatchState> {
  let state = initial;
  const { t } = deps;
  const noun = deps.noun ?? 'database';
  const set = (index: number, patch: Partial<BatchItem>) => {
    state = updateItem(state, index, patch);
    deps.onChange(state);
  };
  for (let i = 0; i < state.items.length; i++) {
    if (deps.stopped()) {
      set(i, { status: 'cancelled', note: t('batch.notStarted') });
      continue;
    }
    const { database, projectName } = state.items[i];
    const wait = (note: string) => set(i, { note });
    try {
      set(i, { status: 'validating', note: t('batch.testing', { noun }) });
      const tested = await withRetry(() => deps.validate(database), deps, wait);
      if (tested.problem) {
        set(i, { status: 'failed', note: undefined, error: deps.redact(tested.problem) });
        continue;
      }
      if (tested.tables === 0) {
        const error = deps.unitsNoun === 'collections' ? t('batch.emptyCollections', { noun }) : t('batch.emptyTables', { noun });
        set(i, { status: 'failed', note: undefined, error });
        continue;
      }
      if (deps.stopped()) {
        set(i, { status: 'cancelled', note: t('batch.notStarted') });
        continue;
      }
      set(i, { status: 'running', note: t('batch.starting') });
      const started = await withRetry(() => deps.start(database, projectName), deps, wait);
      set(i, { jobId: started.jobId, projectId: started.projectId, projectName: started.projectName, note: undefined });
      const end = await deps.follow(started.jobId, i, (percent) => set(i, { percent }));
      if (end.kind === 'completed') set(i, { status: 'done', percent: 100, issues: end.issues, note: undefined });
      else if (end.kind === 'failed') set(i, { status: 'failed', error: deps.redact(end.error), note: undefined });
      else set(i, { status: 'cancelled', note: t('batch.cancelled') });
    } catch (err) {
      if (deps.stopped()) set(i, { status: 'cancelled', note: t('batch.notStarted') });
      else set(i, { status: 'failed', note: undefined, error: deps.redact((deps.say ?? messageOf)(err) || t('batch.refused')) });
    }
  }
  state = { ...state, finished: true };
  deps.onChange(state);
  return state;
}

/** Waits up to `ms`, ending early once `stopped()` turns true (checked every quarter second). */
export function interruptibleSleep(ms: number, stopped: () => boolean): Promise<void> {
  return new Promise((resolve) => {
    const end = Date.now() + ms;
    const tick = () => {
      if (stopped() || Date.now() >= end) resolve();
      else setTimeout(tick, Math.min(250, end - Date.now()));
    };
    tick();
  });
}
