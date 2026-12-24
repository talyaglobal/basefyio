import { randomUUID } from 'crypto';

/**
 * How far an import has come, so that a worker which takes over a stopped job
 * continues instead of starting again.
 *
 * The queue hands a job to another worker when the first one disappears (a
 * release, a crash). Starting the file again wrote every row of the first run
 * a second time into tables without a conflict rule, and failed with "already
 * exists" for a table the first run had created.
 *
 * Rows and position live in two systems, so writing one after the other always
 * leaves a gap in which only one of them is done. The gap is closed with the
 * transaction id: before the COMMIT the position the batch leads to is stored
 * together with the id of its transaction, and a worker that finds such an open
 * step asks PostgreSQL what became of that transaction.
 */

export interface ImportCounts {
  rowsRead: number;
  rowsInserted: number;
  rowsUpdated: number;
  rowsSkippedConflict: number;
  rowsBad: number;
}

export interface ImportPosition extends ImportCounts {
  /** Index of the file being read. */
  file: number;
  /** Data rows of that file which are dealt with. */
  row: number;
  /** This job created the target table (and removes it again when it fails). */
  createdTable: boolean;
}

export interface BadRow {
  file: number;
  row: number;
  reason: string;
  raw: unknown[];
}

interface OpenStep {
  xid: string;
  next: ImportPosition;
  bad: BadRow[];
}

interface StoredState<R> {
  done: ImportPosition;
  open?: OpenStep;
  result?: R;
}

/** The Redis commands used here (ioredis has them all). */
export interface CheckpointRedis {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, mode: 'EX', seconds: number): Promise<unknown>;
  lrange(key: string, start: number, stop: number): Promise<string[]>;
  del(...keys: string[]): Promise<number>;
  eval(script: string, keys: number, ...args: string[]): Promise<unknown>;
}

export type XidStatus = 'committed' | 'aborted' | 'in progress' | null;

const TTL_SECONDS = 2 * 24 * 3600;

/** Writes only while this worker still owns the job; bad rows are added in the same step. */
const WRITE_IF_OWNER = `
if redis.call('GET', KEYS[2]) ~= ARGV[1] then return 0 end
redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[3])
for i = 4, #ARGV do redis.call('RPUSH', KEYS[3], ARGV[i]) end
if #ARGV > 3 then redis.call('EXPIRE', KEYS[3], ARGV[3]) end
return 1`;

export const START_POSITION: ImportPosition = {
  file: 0,
  row: 0,
  createdTable: false,
  rowsRead: 0,
  rowsInserted: 0,
  rowsUpdated: 0,
  rowsSkippedConflict: 0,
  rowsBad: 0,
};

/** Another worker has taken the job over: this one must stop without touching anything. */
export class ImportTakenOverError extends Error {
  constructor() {
    super('This import continues on another worker.');
  }
}

export class ImportCheckpoint<R = unknown> {
  private readonly owner = randomUUID();
  private done: ImportPosition = { ...START_POSITION };

  constructor(
    private readonly redis: CheckpointRedis,
    private readonly key: string,
    private readonly wait: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  ) {}

  private get ownerKey() {
    return `${this.key}:owner`;
  }
  private get badKey() {
    return `${this.key}:bad`;
  }

  /**
   * Takes the job over and returns where it stands. `xidStatus` tells what became of a
   * transaction of the target database.
   */
  async open(
    xidStatus: (xid: string) => Promise<XidStatus>,
  ): Promise<{ position: ImportPosition; badRows: BadRow[]; result?: R; resumed: boolean }> {
    // First the owner, then the state: from here on the previous worker cannot open a step.
    await this.redis.set(this.ownerKey, this.owner, 'EX', TTL_SECONDS);
    const raw = await this.redis.get(this.key);
    if (!raw) {
      // Noted at once, so that a missing state always means a run from before checkpoints existed.
      await this.write({ done: this.done });
      return { position: { ...START_POSITION }, badRows: [], resumed: false };
    }

    const state = JSON.parse(raw) as StoredState<R>;
    this.done = state.done;
    if (state.open) {
      if ((await this.settled(state.open.xid, xidStatus)) === 'committed') await this.write({ done: state.open.next }, state.open.bad);
      else await this.write({ done: state.done });
      this.done = (JSON.parse((await this.redis.get(this.key))!) as StoredState<R>).done;
    }
    const badRows = (await this.redis.lrange(this.badKey, 0, -1)).map((r) => JSON.parse(r) as BadRow);
    return { position: { ...this.done }, badRows, result: state.result, resumed: true };
  }

  /** The step's transaction is about to commit. Throws when another worker owns the job. */
  async before(xid: string, next: ImportPosition, bad: BadRow[] = []): Promise<void> {
    await this.write({ done: this.done, open: { xid, next, bad } });
  }

  /** The step is done: its transaction has committed, or it needed none. */
  async after(next: ImportPosition, bad: BadRow[] = []): Promise<void> {
    await this.write({ done: next }, bad);
    this.done = next;
  }

  /** The import is finished; a repeated run returns this result. The raw rows are not needed any more. */
  async finish(result: R): Promise<void> {
    await this.write({ done: this.done, result });
    await this.redis.del(this.badKey);
  }

  /** The import has failed for good. */
  async clear(): Promise<void> {
    await this.redis.del(this.key, this.badKey, this.ownerKey);
  }

  private async write(state: StoredState<R>, bad: BadRow[] = []): Promise<void> {
    const ok = await this.redis.eval(
      WRITE_IF_OWNER,
      3,
      this.key,
      this.ownerKey,
      this.badKey,
      this.owner,
      JSON.stringify(state),
      String(TTL_SECONDS),
      ...bad.map((b) => JSON.stringify(b)),
    );
    if (Number(ok) !== 1) throw new ImportTakenOverError();
  }

  /** Waits for a transaction whose connection is only just being given up. */
  private async settled(xid: string, xidStatus: (xid: string) => Promise<XidStatus>): Promise<'committed' | 'aborted'> {
    for (let i = 0; i < 45; i++) {
      const status = await xidStatus(xid);
      if (status === 'committed' || status === 'aborted') return status;
      if (status === null) break;
      await this.wait(2_000);
    }
    throw new Error(
      'The import was interrupted and its last step could not be checked, so it was stopped instead of writing rows twice. Compare the table with the file before importing again.',
    );
  }
}
