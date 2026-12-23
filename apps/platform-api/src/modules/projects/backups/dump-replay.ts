import { createReadStream } from 'fs';

/**
 * Replaying an uploaded `database/dump.sql` without psql.
 *
 * The dump of a project archive is untrusted input: anyone who can create a project
 * can upload one. psql interprets backslash meta-commands anywhere outside quotes
 * (`\!` runs a shell, `\i` / `\o` read and write files, `\c` reconnects, backticks in
 * `\set` run a shell), interpolates `:variables` and re-lexes them, and follows the
 * server's `client_encoding` and `standard_conforming_strings` while lexing. Any
 * difference between a filter's view of the file and psql's view would hand the
 * attacker a shell inside platform-api. So the restore does not use psql at all:
 * the dump is split into statements here and each statement is sent to the server
 * over the pg driver, as the project's own role. Whatever the server receives is
 * only ever parsed as SQL by the server; a split this code gets wrong becomes an
 * SQL error, never a command on the host.
 *
 * - Lines that start with a backslash between statements are psql commands, not SQL:
 *   they are skipped (pg_dump's own `\restrict` / `\unrestrict` silently, anything
 *   else counted so the caller can warn).
 * - `COPY ... FROM stdin` is streamed with the driver's copy-in protocol; the lines
 *   up to the `\.` terminator are data and are passed on unchanged, including lines
 *   that begin with a backslash (`\N` is NULL).
 * - `SET client_encoding` is skipped: the driver always talks UTF-8.
 * - Errors are counted and the replay goes on, as psql did with `ON_ERROR_STOP=0`
 *   (a project role may not be able to run every statement of a dump).
 */

/** One line of the dump, split on `\n` only, so a `\r` stays part of the line. */
export async function* readDumpLines(path: string): AsyncGenerator<string> {
  const stream = createReadStream(path, { encoding: 'utf8', highWaterMark: 1 << 20 });
  let rest = '';
  for await (const chunk of stream as AsyncIterable<string>) {
    rest += chunk;
    let nl = rest.indexOf('\n');
    let start = 0;
    while (nl >= 0) {
      yield rest.slice(start, nl);
      start = nl + 1;
      nl = rest.indexOf('\n', start);
    }
    rest = rest.slice(start);
  }
  if (rest.length) yield rest;
}

export type DumpEvent =
  /** One SQL statement, with the comments that lead it. */
  | { kind: 'sql'; text: string }
  /** A `COPY ... FROM stdin` statement; `data` events follow until `copyEnd`. */
  | { kind: 'copy'; text: string }
  | { kind: 'data'; line: string }
  | { kind: 'copyEnd' }
  /** A psql meta-command line between statements; never executed. */
  | { kind: 'meta'; line: string }
  /** A statement the replay leaves out on purpose (`SET client_encoding`). */
  | { kind: 'skipped'; text: string };

const IDENT_START = /[A-Za-z_\u0080-\uffff]/;
const IDENT_CHAR = /[A-Za-z0-9_$\u0080-\uffff]/;
const DOLLAR_TAG = /^\$(?:[A-Za-z_\u0080-\uffff][A-Za-z0-9_\u0080-\uffff]*)?\$/;

/** pg_dump's own meta-commands (17.6+ / 16.10+), dropped without a warning. */
const PG_DUMP_META = /^\s*\\(?:restrict|unrestrict)(?:\s|$)/;

export function isPgDumpMetaCommand(line: string): boolean {
  return PG_DUMP_META.test(line);
}

/**
 * Splits a dump into statements, line by line, so a dump of any size streams.
 *
 * The rules follow psql's lexer where it matters for splitting: quotes, `E''`
 * escapes, quoted identifiers, dollar quoting, nested block comments, a `;` inside
 * parentheses (rules) or inside `BEGIN ... END` (SQL-standard function bodies) does
 * not end a statement. Plain strings follow `standard_conforming_strings = on`, which
 * every pg_dump sets.
 */
export class DumpStatementSplitter {
  private mode: 'normal' | 'squote' | 'dquote' | 'dollar' | 'block' | 'copy' = 'normal';
  private escapeString = false;
  private dollarTag = '';
  private blockDepth = 0;
  private parenDepth = 0;
  private beginDepth = 0;
  private identifierCount = 0;
  private words: string[] = [];
  private buf: string[] = [];
  private hasContent = false;
  private afterCopy: string | null = null;
  /** The last two words of the statement, kept past the 64-word cap (a wide `COPY ... FROM stdin`). */
  private tailWords: [string, string] = ['', ''];
  /** Backslashes outside quotes inside a statement: psql would run them as commands. */
  strayBackslashes = 0;
  /**
   * `COPY` statements that do not read from stdin (`COPY ... TO/FROM 'file'`, `PROGRAM`, `TO stdout`).
   * pg_dump never writes one; the backup drill refuses a dump that has any.
   */
  serverCopies = 0;

  /** True while the lines pushed are COPY data. */
  get inCopyData(): boolean {
    return this.mode === 'copy';
  }

  push(line: string): DumpEvent[] {
    const out: DumpEvent[] = [];
    if (this.mode === 'copy') {
      if (line === '\\.' || line === '\\.\r') {
        this.mode = 'normal';
        out.push({ kind: 'copyEnd' });
        const rest = this.afterCopy;
        this.afterCopy = null;
        if (rest !== null && rest.trim()) out.push(...this.push(rest));
      } else {
        out.push({ kind: 'data', line });
      }
      return out;
    }
    // A backslash command between statements (only comments or blanks so far).
    if (this.mode === 'normal' && !this.hasContent && /^\s*\\/.test(line)) {
      out.push({ kind: 'meta', line });
      return out;
    }
    this.scan(line, out);
    return out;
  }

  /** At the end of the file: the last statement, even without its `;`. */
  end(): DumpEvent[] {
    const out: DumpEvent[] = [];
    if (this.mode !== 'copy' && this.hasContent) this.emit(this.buf.join('\n'), out);
    this.reset();
    return out;
  }

  private reset() {
    this.buf = [];
    this.words = [];
    this.tailWords = ['', ''];
    this.hasContent = false;
    this.parenDepth = 0;
    this.beginDepth = 0;
    this.identifierCount = 0;
  }

  private emit(text: string, out: DumpEvent[]): boolean {
    const w = this.words;
    if (w[0] === 'copy') {
      for (let i = 1; i + 1 < w.length; i++) {
        if (w[i] === 'from' && w[i + 1] === 'stdin') {
          out.push({ kind: 'copy', text });
          return true;
        }
      }
      if (this.tailWords[0] === 'from' && this.tailWords[1] === 'stdin') {
        out.push({ kind: 'copy', text });
        return true;
      }
      this.serverCopies++;
    }
    const setsEncoding =
      (w[0] === 'set' && (w[1] === 'client_encoding' || w[1] === 'names' ||
        ((w[1] === 'session' || w[1] === 'local') && (w[2] === 'client_encoding' || w[2] === 'names')))) ||
      (w[0] === 'reset' && w[1] === 'client_encoding');
    out.push(setsEncoding ? { kind: 'skipped', text } : { kind: 'sql', text });
    return false;
  }

  private scan(line: string, out: DumpEvent[]) {
    let i = 0;
    let segStart = 0;
    const n = line.length;
    while (i < n) {
      const c = line[i];
      switch (this.mode) {
        case 'squote': {
          if (this.escapeString && c === '\\') {
            i += 2;
            continue;
          }
          if (c === "'") {
            if (line[i + 1] === "'") {
              i += 2;
              continue;
            }
            this.mode = 'normal';
          }
          i++;
          continue;
        }
        case 'dquote': {
          if (c === '"') {
            if (line[i + 1] === '"') {
              i += 2;
              continue;
            }
            this.mode = 'normal';
          }
          i++;
          continue;
        }
        case 'dollar': {
          const close = line.indexOf(this.dollarTag, i);
          if (close < 0) {
            i = n;
            continue;
          }
          i = close + this.dollarTag.length;
          this.mode = 'normal';
          continue;
        }
        case 'block': {
          if (c === '/' && line[i + 1] === '*') {
            this.blockDepth++;
            i += 2;
            continue;
          }
          if (c === '*' && line[i + 1] === '/') {
            this.blockDepth--;
            i += 2;
            if (this.blockDepth === 0) this.mode = 'normal';
            continue;
          }
          i++;
          continue;
        }
        default:
          break;
      }
      // normal
      if (c === '-' && line[i + 1] === '-') {
        i = n;
        continue;
      }
      if (c === '/' && line[i + 1] === '*') {
        this.mode = 'block';
        this.blockDepth = 1;
        i += 2;
        continue;
      }
      if (c === ' ' || c === '\t' || c === '\r' || c === '\f' || c === '\v') {
        i++;
        continue;
      }
      this.hasContent = true;
      if (c === "'") {
        this.mode = 'squote';
        this.escapeString = false;
        i++;
        continue;
      }
      if (c === '"') {
        this.mode = 'dquote';
        i++;
        continue;
      }
      if (c === '$') {
        const m = DOLLAR_TAG.exec(line.slice(i, i + 256));
        if (m) {
          this.mode = 'dollar';
          this.dollarTag = m[0];
          i += m[0].length;
          continue;
        }
        i++;
        continue;
      }
      if (IDENT_START.test(c)) {
        let j = i + 1;
        while (j < n && IDENT_CHAR.test(line[j])) j++;
        const word = line.slice(i, j).toLowerCase();
        if (word === 'e' && line[j] === "'") {
          this.mode = 'squote';
          this.escapeString = true;
          i = j + 1;
          continue;
        }
        this.identifierCount++;
        if (word === 'begin' || word === 'case') {
          if (this.identifierCount > 1) this.beginDepth++;
        } else if (word === 'end') {
          if (this.beginDepth > 0) this.beginDepth--;
        }
        if (this.words.length < 64) this.words.push(word);
        this.tailWords = [this.tailWords[1], word];
        i = j;
        continue;
      }
      if (c === '\\') this.strayBackslashes++;
      else if (c === '(') this.parenDepth++;
      else if (c === ')') this.parenDepth = Math.max(0, this.parenDepth - 1);
      else if (c === ';' && this.parenDepth === 0 && this.beginDepth === 0) {
        this.buf.push(line.slice(segStart, i + 1));
        const isCopy = this.emit(this.buf.join('\n'), out);
        this.reset();
        const rest = line.slice(i + 1);
        if (isCopy) {
          // Data starts on the next line; what follows the `;` runs after the copy.
          this.mode = 'copy';
          this.afterCopy = rest;
          return;
        }
        segStart = i + 1;
        i++;
        if (!rest.trim()) return;
        continue;
      }
      i++;
    }
    const tail = line.slice(segStart);
    if (this.hasContent || this.buf.length || tail.trim()) this.buf.push(tail);
  }
}

/** The events of a dump file, in order, with `rewrite` applied to every SQL line. */
export async function* dumpEvents(path: string, rewrite?: (line: string) => string): AsyncGenerator<DumpEvent> {
  const splitter = new DumpStatementSplitter();
  for await (const raw of readDumpLines(path)) {
    const line = rewrite && !splitter.inCopyData ? rewrite(raw) : raw;
    for (const ev of splitter.push(line)) yield ev;
  }
  for (const ev of splitter.end()) yield ev;
}

/** The part of a pg Client the replay needs. */
export interface ReplayClient {
  query(...args: any[]): any;
}

interface PgConnection {
  query(text: string): void;
  sendCopyFromChunk(chunk: Buffer): void;
  endCopyFrom(): void;
  stream: NodeJS.WritableStream & { writableNeedDrain?: boolean; writable?: boolean };
}

const COPY_CHUNK_BYTES = 256 * 1024;

/**
 * A pg "submittable" for `COPY ... FROM stdin`: sends the statement, then the data
 * lines pulled from the dump. If the server refuses the COPY (no such table), no
 * line is sent and the caller skips the data; if it fails midway, the remaining
 * lines are read and dropped.
 */
export class CopyFromDump {
  started = false;
  private error: Error | null = null;
  private ready = false;
  private pumping = false;
  private settle!: (err: Error | null) => void;
  readonly done: Promise<Error | null>;

  constructor(readonly text: string, private readonly pull: () => Promise<string | null>) {
    this.done = new Promise((resolve) => (this.settle = resolve));
  }

  submit(connection: PgConnection) {
    connection.query(this.text);
  }

  handleCopyInResponse(connection: PgConnection) {
    this.started = true;
    this.pumping = true;
    void this.pump(connection).then(
      () => {
        this.pumping = false;
        this.finish();
      },
      (err) => {
        this.error = this.error ?? (err instanceof Error ? err : new Error(String(err)));
        this.pumping = false;
        this.finish();
      },
    );
  }

  private async pump(connection: PgConnection) {
    let parts: string[] = [];
    let size = 0;
    const flush = async () => {
      if (!parts.length) return;
      const chunk = Buffer.from(parts.join(''), 'utf8');
      parts = [];
      size = 0;
      if (this.error || connection.stream.writable === false) return;
      connection.sendCopyFromChunk(chunk);
      if (connection.stream.writableNeedDrain) await waitForDrain(connection.stream);
    };
    for (let line = await this.pull(); line !== null; line = await this.pull()) {
      if (this.error) continue;
      parts.push(line, '\n');
      size += line.length + 1;
      if (size >= COPY_CHUNK_BYTES) await flush();
    }
    await flush();
    if (!this.error && connection.stream.writable !== false) connection.endCopyFrom();
  }

  handleError(err: Error) {
    this.error = err;
    this.finish();
  }

  handleReadyForQuery() {
    this.ready = true;
    this.finish();
  }

  private finish() {
    if (this.pumping) return;
    if (this.error || this.ready) this.settle(this.error);
  }

  handleCommandComplete() {}
  handleRowDescription() {}
  handleDataRow() {}
  handleEmptyQuery() {}
  handlePortalSuspended() {}
  handleCopyData() {}
}

function waitForDrain(stream: NodeJS.WritableStream): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      stream.off('drain', done);
      stream.off('close', done);
      stream.off('error', done);
      resolve();
    };
    stream.on('drain', done);
    stream.on('close', done);
    stream.on('error', done);
  });
}

export interface DumpReplayResult {
  statements: number;
  copies: number;
  errorCount: number;
  /** The first error messages, for the log. */
  errors: string[];
  /** psql commands found between statements and not run (pg_dump's `\restrict` excluded). */
  metaCommandsSkipped: number;
  /**
   * `CREATE TABLE` statements the server refused (a type of a missing extension, a missing schema),
   * so the table and its rows are not in the restored database. "already exists" is not listed.
   */
  failedTables: Array<{ table: string; reason: string }>;
}

const CREATE_TABLE_RE =
  /^(?:\s|--[^\n]*\n|\/\*[\s\S]*?\*\/)*CREATE\s+(?:UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?((?:"(?:[^"]|"")+"|[A-Za-z0-9_$]+)(?:\.(?:"(?:[^"]|"")+"|[A-Za-z0-9_$]+))?)/i;

/** The table a `CREATE TABLE` statement names, or null for any other statement. */
export function createdTableName(statement: string): string | null {
  const m = CREATE_TABLE_RE.exec(statement);
  return m ? m[1].replace(/"/g, '') : null;
}

/**
 * Run `before`, then every statement of the dump, then `after`, on `client`.
 * `rewrite` sees every line outside COPY data (the ACL rewriter).
 */
export async function replayDump(
  client: ReplayClient,
  dumpPath: string,
  opts: { before?: string[]; after?: string[]; rewrite?: (line: string) => string; isAlive?: () => boolean } = {},
): Promise<DumpReplayResult> {
  const result: DumpReplayResult = { statements: 0, copies: 0, errorCount: 0, errors: [], metaCommandsSkipped: 0, failedTables: [] };
  const alive = opts.isAlive ?? (() => true);
  const fail = (err: any) => {
    result.errorCount++;
    if (result.errors.length < 20) result.errors.push(String(err?.message ?? err).slice(0, 300));
  };
  const run = async (text: string) => {
    if (!alive()) throw new Error('the database connection was lost during the restore');
    result.statements++;
    try {
      await client.query(text);
    } catch (err: any) {
      fail(err);
      const table = createdTableName(text);
      // 42P07: the table is already there (an overwrite keeps it); every other failure leaves it out.
      if (table && err?.code !== '42P07' && result.failedTables.length < 200) {
        result.failedTables.push({ table, reason: String(err?.message ?? err).slice(0, 160) });
      }
    }
  };

  for (const b of opts.before ?? []) await run(b);

  const events = dumpEvents(dumpPath, opts.rewrite);
  const pullData = async (): Promise<string | null> => {
    const next = await events.next();
    if (next.done) return null;
    const ev = next.value;
    if (ev.kind === 'data') return ev.line;
    // copyEnd, or the file ended inside the data.
    return null;
  };
  try {
    for (let next = await events.next(); !next.done; next = await events.next()) {
      const ev = next.value;
      switch (ev.kind) {
        case 'sql':
          await run(ev.text);
          break;
        case 'copy': {
          if (!alive()) throw new Error('the database connection was lost during the restore');
          result.statements++;
          result.copies++;
          const copy = new CopyFromDump(ev.text, pullData);
          client.query(copy);
          const err = await copy.done;
          if (err) fail(err);
          // The server refused the COPY before taking data: skip its data lines.
          if (!copy.started) while ((await pullData()) !== null);
          break;
        }
        case 'meta':
          if (!isPgDumpMetaCommand(ev.line)) result.metaCommandsSkipped++;
          break;
        default:
          // data / copyEnd outside a copy cannot happen; skipped statements are not run.
          break;
      }
    }
  } finally {
    await events.return(undefined);
  }

  for (const a of opts.after ?? []) await run(a);
  return result;
}
