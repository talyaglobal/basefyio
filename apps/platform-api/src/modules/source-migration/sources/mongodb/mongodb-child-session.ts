import { execFile, fork, type ChildProcess } from 'child_process';
import { existsSync } from 'fs';
import { readFile } from 'fs/promises';
import { join } from 'path';
import type { Document } from 'mongodb';
import { connectFailure } from '../../net/connect-failure';
import {
  CHILD_OVER_LIMIT_EXIT,
  childEnv,
  childMaxRssBytes,
  decodeDocument,
  decodeValue,
  encodeDocument,
  fromChildFailure,
  overLimitError,
  type ChildMessage,
  type ChildOp,
  type ChildOpenConfig,
  type ParentMessage,
} from './mongodb-child-protocol';
import type { MongoCredentials } from './mongodb-credentials';
import type { MongoIndexSpec } from './mongodb-indexes';
import { listedDatabasesFrom, MongoSession, type FindOptions, type ListedMongoDatabase, type MongoOpenOptions, type MongoReader } from './mongodb-source';

/** How the child is started: the entry file and the runtime flags it needs. */
export interface ChildEntry {
  file: string;
  execArgv: string[];
}

/**
 * The child entry beside this file: the compiled `mongodb-child.js` in the dist the process runs from (the api and
 * the migration worker image start nothing else), or the TypeScript source under ts-node when running from source.
 */
export function defaultChildEntry(): ChildEntry {
  const js = join(__dirname, 'mongodb-child.js');
  if (existsSync(js)) return { file: js, execArgv: [] };
  return { file: join(__dirname, 'mongodb-child.ts'), execArgv: ['-r', 'ts-node/register/transpile-only'] };
}

/** How often the parent reads the child's memory. */
export const WATCH_MS = 100;

/** The resident set of another process: /proc on Linux, `ps` elsewhere (development machines). */
export async function residentBytes(pid: number): Promise<number | null> {
  try {
    const status = await readFile(`/proc/${pid}/status`, 'utf8');
    const m = /^VmRSS:\s+(\d+)\s+kB/m.exec(status);
    if (m) return Number(m[1]) * 1024;
  } catch {
    /* not Linux, or the process is gone */
  }
  return new Promise((resolve) => {
    execFile('ps', ['-o', 'rss=', '-p', String(pid)], { timeout: 2000 }, (err, out) => {
      const kb = Number.parseInt(String(out ?? '').trim(), 10);
      resolve(err || !Number.isFinite(kb) ? null : kb * 1024);
    });
  });
}

interface Pending {
  resolve: (msg: ChildMessage) => void;
  reject: (err: Error) => void;
}

/** Children still running, killed when this process exits. */
const live = new Set<ChildProcess>();
let exitHook = false;

function trackForExit(child: ChildProcess): void {
  live.add(child);
  child.once('exit', () => live.delete(child));
  if (exitHook) return;
  exitHook = true;
  process.once('exit', () => {
    for (const c of live) c.kill('SIGKILL');
  });
}

/** One child process and its watchdog; the MongoReader the session reads through. */
export class ChildReader implements MongoReader {
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private failure: Error | null = null;
  private readonly watch: ReturnType<typeof setInterval>;
  private watching = false;
  /** Highest resident set read so far (for the log and the specs). */
  peakRss = 0;

  constructor(
    readonly child: ChildProcess,
    private readonly maxRssBytes: number,
    private readonly log: (text: string) => void,
  ) {
    trackForExit(child);
    child.on('message', (msg: ChildMessage) => this.onMessage(msg));
    child.on('exit', (code, signal) => {
      clearInterval(this.watch);
      if (!this.failure) {
        this.failure = code === CHILD_OVER_LIMIT_EXIT ? overLimitError() : connectFailure(`child:${signal ?? code ?? 'exit'}`);
      }
      for (const p of this.pending.values()) p.reject(this.failure);
      this.pending.clear();
    });
    child.on('error', () => undefined);
    this.watch = setInterval(() => void this.check(), WATCH_MS);
    this.watch.unref?.();
  }

  get pid(): number | undefined {
    return this.child.pid;
  }

  private async check(): Promise<void> {
    if (this.watching || this.failure || this.child.pid === undefined) return;
    this.watching = true;
    try {
      const rss = await residentBytes(this.child.pid);
      if (rss !== null) this.peakRss = Math.max(this.peakRss, rss);
      if (rss !== null && rss > this.maxRssBytes && !this.failure) {
        this.failure = overLimitError();
        this.log(`MongoDB child ${this.child.pid} passed ${Math.round(this.maxRssBytes / 1048576)} MB (${Math.round(rss / 1048576)} MB) and was killed`);
        this.child.kill('SIGKILL');
      }
    } finally {
      this.watching = false;
    }
  }

  private onMessage(msg: ChildMessage): void {
    if (msg.t === 'log') return this.log(msg.text);
    if (msg.t === 'ready') return;
    const p = this.pending.get(msg.id);
    if (!p) return;
    this.pending.delete(msg.id);
    if (msg.t === 'err') p.reject(fromChildFailure(msg.error));
    else p.resolve(msg);
  }

  /** One request, one answer: the child does nothing else in between. */
  request(body: Omit<ParentMessage, 'id'>): Promise<ChildMessage> {
    if (this.failure) return Promise.reject(this.failure);
    const id = this.nextId++;
    return new Promise<ChildMessage>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.child.send({ ...body, id } as ParentMessage, (err) => {
        if (err && this.pending.delete(id)) reject(this.failure ?? connectFailure('child:send'));
      });
    });
  }

  private async call<T>(op: ChildOp): Promise<T> {
    const msg = await this.request({ t: 'call', ...op } as Omit<ParentMessage, 'id'>);
    return msg.t === 'ok' && msg.value ? decodeValue<T>(msg.value) : (undefined as T);
  }

  command(cmd: Record<string, unknown>): Promise<Document> {
    return this.call<Document>({ op: 'command', cmd });
  }

  listCollections(): Promise<Array<{ name: string; type?: string; options?: Document }>> {
    return this.call({ op: 'listCollections' });
  }

  async listDatabases(): Promise<ListedMongoDatabase[]> {
    // Plain values again on this side: what the child sends is checked as a reply from the server would be.
    const value = await this.call<unknown>({ op: 'listDatabases' });
    return listedDatabasesFrom({ databases: Array.isArray(value) ? value : [] });
  }

  listIndexes(collection: string): Promise<MongoIndexSpec[]> {
    return this.call({ op: 'listIndexes', collection });
  }

  estimatedCount(collection: string): Promise<number> {
    return this.call<number>({ op: 'estimatedCount', collection });
  }

  async find(collection: string, filter: Document, opts: FindOptions): Promise<Array<{ doc: Document; size: number }>> {
    const msg = await this.request({ t: 'call', op: 'find', collection, filter: encodeDocument(filter), opts } as Omit<ParentMessage, 'id'>);
    if (msg.t !== 'ok' || !msg.docs) return [];
    const sizes = msg.sizes ?? [];
    return msg.docs.map((bytes, i) => ({ doc: decodeDocument(bytes), size: sizes[i] ?? bytes.byteLength }));
  }

  /** Asks the child to close its client and exit; kills it when it does not within a second. */
  async close(): Promise<void> {
    if (this.child.exitCode !== null || this.child.signalCode !== null) return;
    const exited = new Promise<void>((r) => this.child.once('exit', () => r()));
    this.request({ t: 'close' }).catch(() => undefined);
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([exited, new Promise<void>((r) => (timer = setTimeout(r, 1000)))]);
    if (timer !== undefined) clearTimeout(timer);
    if (this.child.exitCode === null && this.child.signalCode === null) this.child.kill('SIGKILL');
    clearInterval(this.watch);
  }

  /** Stops the child at once (a cancel, a deadline). */
  kill(): void {
    this.child.kill('SIGKILL');
  }
}

export interface ChildSessionOptions {
  entry?: ChildEntry;
  maxRssBytes?: number;
  log?: (text: string) => void;
  /** Plain-value options passed to the child's MongoSource (a test server without TLS, shorter timeouts). */
  source?: Pick<MongoOpenOptions, 'plainForTests' | 'connectTimeoutMs' | 'serverSelectionTimeoutMs' | 'wrapReader'>;
}

/**
 * Opens a MongoDB session whose driver runs in a child process. The parent keeps the session logic (listing,
 * sampling, the proposal, paging) and reads through the child one request at a time.
 */
export async function openMongoInChild(creds: MongoCredentials, opts: ChildSessionOptions = {}): Promise<MongoSession> {
  const entry = opts.entry ?? defaultChildEntry();
  const maxRssBytes = opts.maxRssBytes ?? childMaxRssBytes();
  const log = opts.log ?? (() => undefined);
  const child = fork(entry.file, [], {
    env: childEnv(),
    execArgv: entry.execArgv,
    serialization: 'advanced',
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });
  // A child's own error output goes to our log, cut short; credentials never reach it (they come over IPC).
  child.stderr?.on('data', (chunk: Buffer) => log(`MongoDB child: ${String(chunk).slice(0, 300)}`));
  const reader = new ChildReader(child, maxRssBytes, log);
  const config: ChildOpenConfig = {
    maxRssBytes,
    ...(opts.source?.plainForTests ? { plainForTests: true } : {}),
    ...(opts.source?.connectTimeoutMs ? { connectTimeoutMs: opts.source.connectTimeoutMs } : {}),
    ...(opts.source?.serverSelectionTimeoutMs ? { serverSelectionTimeoutMs: opts.source.serverSelectionTimeoutMs } : {}),
  };
  try {
    const opened = await reader.request({ t: 'open', creds, config } as Omit<ParentMessage, 'id'>);
    if (opened.t !== 'opened') throw connectFailure('child:open');
    const wrapped = opts.source?.wrapReader ? opts.source.wrapReader(reader) : reader;
    return new MongoSession(wrapped, opened.database, opened.member, decodeValue<Document>(opened.hello), creds.password);
  } catch (err) {
    reader.kill();
    throw err;
  }
}
