/**
 * Several databases in one run (PostgreSQL, MySQL/MariaDB, SQL Server). A basefyio project holds one database and the
 * server runs one migration per team at a time, so a run over several databases is a queue kept by the browser: one
 * new project per database, started one after the other. Each database is tested on its own (the same validate call
 * with its name), then started with every table (no table filter), then followed until its job ends; the next one
 * starts only after that. A database that fails or is refused is recorded and the run goes on with the next.
 *
 * Nothing here talks to the server: the dialog passes the calls in (BatchDeps), so the order, the waits and the
 * bookkeeping are tested without a network.
 */
import type { ListedDatabase } from './types';
import { chooseDatabaseBlocker, supportsBatch, type DatabaseChoice, type DatabaseListSource } from './migration-databases';
import { estimateCopySeconds } from './migration-tables';
import { formatBytes, formatDuration } from './firestore-migration';

export { supportsBatch, type BatchSource } from './migration-databases';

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
export function batchPickBlocker(choice: DatabaseChoice, prefix: string): string {
  const n = choice.pickedMany.length;
  if (n === 0) return chooseDatabaseBlocker(choice.source);
  if (n === 1) return `Continue with ${choice.pickedMany[0]}, or pick more databases.`;
  const p = prefix.trim();
  if (p.length === 1) return 'Name the target project.';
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
export function batchSizeText(databases: readonly ListedDatabase[]): string {
  const n = databases.length;
  const { bytes, unknown, seconds } = batchEstimate(databases);
  const parts = [`${n} database${n === 1 ? '' : 's'}`];
  if (unknown < n) parts.push(`${formatBytes(bytes)}${unknown > 0 ? ` known (${unknown} size${unknown === 1 ? '' : 's'} unknown)` : ''}`);
  else parts.push('size unknown');
  if (unknown === 0 && seconds > 0) parts.push(`about ${formatDuration(seconds)} of copying`);
  return parts.join(', ');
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
export function batchProgressText(state: BatchState): string {
  const c = batchCounts(state);
  const parts = [`${c.done} of ${c.total} done`];
  if (c.failed) parts.push(`${c.failed} failed`);
  if (c.cancelled) parts.push(`${c.cancelled} not run`);
  return parts.join(' · ');
}

/** How a followed job ended. */
export type BatchJobEnd = { kind: 'completed'; issues: number } | { kind: 'failed'; error: string } | { kind: 'stopped' };

export interface BatchDeps {
  /** Test the database with the run's connection; the number of tables it would copy. Throws when refused. */
  validate(database: string): Promise<{ tables: number }>;
  /** Start the copy of every table of the database into a new project with this name. Throws when refused. */
  start(database: string, projectName: string): Promise<{ jobId: string; projectId: string; projectName: string }>;
  /** Follow the job until it ends (or the run is stopped). */
  follow(jobId: string, index: number, onPercent: (percent: number) => void): Promise<BatchJobEnd>;
  onChange(state: BatchState): void;
  /** True once the person stopped the run. */
  stopped(): boolean;
  sleep(ms: number): Promise<void>;
  redact(text: string): string;
}

/** The longest an item waits for a busy server before it counts as failed. */
export const MAX_WAIT_MS = 12 * 60 * 1000;

interface HttpLikeError {
  status?: unknown;
  message?: unknown;
}

function messageOf(err: unknown): string {
  const m = (err as HttpLikeError | null)?.message;
  return typeof m === 'string' && m ? m : 'The request was refused';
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
      onWait(`Waiting for the server: ${deps.redact(messageOf(err))} Trying again in ${Math.round(delay / 1000)} s.`);
      await deps.sleep(delay);
      waited += delay;
      if (deps.stopped()) throw err;
    }
  }
}

/** Run the queue: every item in order, one at a time; a failure is recorded and the next item starts. */
export async function runMigrationBatch(initial: BatchState, deps: BatchDeps): Promise<BatchState> {
  let state = initial;
  const set = (index: number, patch: Partial<BatchItem>) => {
    state = updateItem(state, index, patch);
    deps.onChange(state);
  };
  for (let i = 0; i < state.items.length; i++) {
    if (deps.stopped()) {
      set(i, { status: 'cancelled', note: 'Not started: the run was stopped.' });
      continue;
    }
    const { database, projectName } = state.items[i];
    const wait = (note: string) => set(i, { note });
    try {
      set(i, { status: 'validating', note: 'Testing the connection to this database' });
      const tested = await withRetry(() => deps.validate(database), deps, wait);
      if (tested.tables === 0) {
        set(i, { status: 'failed', note: undefined, error: 'This database has no tables to copy.' });
        continue;
      }
      if (deps.stopped()) {
        set(i, { status: 'cancelled', note: 'Not started: the run was stopped.' });
        continue;
      }
      set(i, { status: 'running', note: 'Starting' });
      const started = await withRetry(() => deps.start(database, projectName), deps, wait);
      set(i, { jobId: started.jobId, projectId: started.projectId, projectName: started.projectName, note: undefined });
      const end = await deps.follow(started.jobId, i, (percent) => set(i, { percent }));
      if (end.kind === 'completed') set(i, { status: 'done', percent: 100, issues: end.issues, note: undefined });
      else if (end.kind === 'failed') set(i, { status: 'failed', error: deps.redact(end.error), note: undefined });
      else set(i, { status: 'cancelled', note: 'Cancelled: its new project is deleted.' });
    } catch (err) {
      if (deps.stopped()) set(i, { status: 'cancelled', note: 'Not started: the run was stopped.' });
      else set(i, { status: 'failed', note: undefined, error: deps.redact(messageOf(err)) });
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
