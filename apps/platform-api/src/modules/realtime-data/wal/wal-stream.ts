import type { ChangeSink, CommittedTransaction, RawChange, RelationInfo } from './change-sink';
import { parseCopyData, parsePgOutput, pgTimestampToDate, lsnToString, type Lsn, type PgOutputMessage } from './pgoutput-parser';
import { ReplicationConnection, type ReplicationTarget } from './replication-connection';
import { WAL_LIMITS } from './wal.constants';

/**
 * One project's stream from the database log: a replication connection, the pgoutput messages
 * assembled into committed transactions, handed to the sinks in commit order, and the LSN
 * acknowledged only after every sink finished the transaction (plan 2.4).
 *
 * The transaction assembly (`TxAssembler`) is separate from I/O so it can be tested with byte fixtures.
 */

export type WalStreamState = 'idle' | 'starting' | 'live' | 'stopping' | 'stopped' | 'failed';

interface Logger {
  log(msg: string): void;
  warn(msg: string): void;
  debug?(msg: string): void;
}

interface OpenTx {
  xid: number;
  commitTime: bigint;
  changes: RawChange[];
  /** Subtransaction id of each change (streamed transactions only), for partial aborts. */
  subXids?: number[];
  perRelation: Map<number, number>;
  dropped: Record<string, number>;
}

/** Turns pgoutput messages into committed transactions. Holds the relation cache and open transactions. */
export class TxAssembler {
  readonly relations = new Map<number, RelationInfo>();
  private current: OpenTx | null = null;
  private readonly streamed = new Map<number, OpenTx>();
  private streamXid: number | null = null;
  /** Changes held in memory across open transactions. */
  heldChanges = 0;

  constructor(
    private readonly projectId: string,
    private readonly maxPerRelation: number = WAL_LIMITS.changesPerTxPerEntity,
  ) {}

  get inStream(): boolean {
    return this.streamXid !== null;
  }

  private open(xid: number, commitTime = 0n): OpenTx {
    return { xid, commitTime, changes: [], perRelation: new Map(), dropped: {} };
  }

  private add(tx: OpenTx, relationId: number, change: RawChange, subXid?: number): void {
    const rel = this.relations.get(relationId);
    const n = (tx.perRelation.get(relationId) ?? 0) + 1;
    tx.perRelation.set(relationId, n);
    // Beyond the per-entity cap the change is only counted (announced as skipped); memory stays bounded.
    if (n > this.maxPerRelation) {
      const key = rel ? `${rel.schema}.${rel.name}` : `?.${relationId}`;
      tx.dropped[key] = (tx.dropped[key] ?? 0) + 1;
      return;
    }
    tx.changes.push(change);
    if (subXid !== undefined) (tx.subXids ??= []).push(subXid);
    this.heldChanges++;
  }

  private relation(id: number): RelationInfo {
    const rel = this.relations.get(id);
    if (!rel) throw new Error(`change for unknown relation ${id} (no Relation message seen)`);
    return rel;
  }

  private target(xid: number | undefined): { tx: OpenTx; subXid?: number } | null {
    if (this.streamXid !== null) {
      let tx = this.streamed.get(this.streamXid);
      if (!tx) {
        tx = this.open(this.streamXid);
        this.streamed.set(this.streamXid, tx);
      }
      return { tx, subXid: xid ?? this.streamXid };
    }
    return this.current ? { tx: this.current } : null;
  }

  private finish(tx: OpenTx, commitLsn: Lsn, endLsn: Lsn, commitTime: bigint): CommittedTransaction {
    this.heldChanges -= tx.changes.length;
    return {
      projectId: this.projectId,
      xid: tx.xid,
      commitLsn,
      endLsn,
      commitTime: pgTimestampToDate(commitTime),
      changes: tx.changes,
      ...(Object.keys(tx.dropped).length ? { dropped: tx.dropped } : {}),
    };
  }

  /** Feed one pgoutput payload; returns the transaction it committed, if any. */
  push(data: Buffer): CommittedTransaction | null {
    const msg: PgOutputMessage = parsePgOutput(data, this.inStream);
    switch (msg.tag) {
      case 'begin':
        this.current = this.open(msg.xid, msg.commitTime);
        return null;
      case 'commit': {
        const tx = this.current;
        this.current = null;
        if (!tx) return null;
        return this.finish(tx, msg.commitLsn, msg.endLsn, msg.commitTime);
      }
      case 'relation':
        this.relations.set(msg.relationId, {
          relationId: msg.relationId,
          schema: msg.schema,
          name: msg.name,
          replicaIdentity: msg.replicaIdentity,
          columns: msg.columns,
        });
        return null;
      case 'insert': {
        const t = this.target(msg.xid);
        if (t) this.add(t.tx, msg.relationId, { op: 'insert', relation: this.relation(msg.relationId), new: msg.new }, t.subXid);
        return null;
      }
      case 'update': {
        const t = this.target(msg.xid);
        if (t) {
          this.add(
            t.tx,
            msg.relationId,
            { op: 'update', relation: this.relation(msg.relationId), oldKind: msg.oldKind, old: msg.old, new: msg.new },
            t.subXid,
          );
        }
        return null;
      }
      case 'delete': {
        const t = this.target(msg.xid);
        if (t) this.add(t.tx, msg.relationId, { op: 'delete', relation: this.relation(msg.relationId), oldKind: msg.oldKind, old: msg.old }, t.subXid);
        return null;
      }
      case 'truncate': {
        const t = this.target(msg.xid);
        if (t) {
          const relations = msg.relationIds.map((id) => this.relations.get(id)).filter((r): r is RelationInfo => !!r);
          t.tx.changes.push({ op: 'truncate', relations });
          if (t.subXid !== undefined) (t.tx.subXids ??= []).push(t.subXid);
          this.heldChanges++;
        }
        return null;
      }
      case 'stream_start':
        this.streamXid = msg.xid;
        return null;
      case 'stream_stop':
        this.streamXid = null;
        return null;
      case 'stream_commit': {
        const tx = this.streamed.get(msg.xid);
        this.streamed.delete(msg.xid);
        if (!tx) return null;
        return this.finish(tx, msg.commitLsn, msg.endLsn, msg.commitTime);
      }
      case 'stream_abort': {
        const tx = this.streamed.get(msg.xid);
        if (!tx) return null;
        if (msg.subXid === msg.xid) {
          this.heldChanges -= tx.changes.length;
          this.streamed.delete(msg.xid);
          return null;
        }
        // A subtransaction aborted: drop its changes and everything after its first one (its own
        // children follow it), exactly as the built-in apply worker does.
        const first = tx.subXids?.indexOf(msg.subXid) ?? -1;
        if (first >= 0) {
          this.heldChanges -= tx.changes.length - first;
          tx.changes.length = first;
          tx.subXids!.length = first;
        }
        return null;
      }
      default:
        // origin, type, message: nothing to publish.
        return null;
    }
  }

  /** Nothing is buffered: every change seen so far belongs to a handed-over transaction. */
  idle(): boolean {
    return this.current === null && this.streamed.size === 0;
  }
}

export interface WalStreamOptions {
  projectId: string;
  target: ReplicationTarget;
  slot: string;
  publications: string[];
  /** Temporary slot: dies with the connection; nothing to resume from after a restart. */
  temporary: boolean;
  streaming?: boolean;
  sinks: ChangeSink[];
  logger: Logger;
  /** Injected for tests. */
  connectionFactory?: (target: ReplicationTarget, appName: string) => ReplicationConnection;
  slotCreateTimeoutMs?: number;
  statusIntervalMs?: number;
  maxQueuedChanges?: number;
}

export class WalStream {
  state: WalStreamState = 'idle';
  lastError: string | null = null;
  /** Everything up to here has been handled by every sink. */
  ackedLsn: Lsn = 0n;
  lastServerLsn: Lsn = 0n;
  startedAt: Date | null = null;
  lastGap: { at: Date; reason: string } | null = null;
  events = 0;

  private conn: ReplicationConnection | null = null;
  private assembler: TxAssembler;
  private queue: CommittedTransaction[] = [];
  private queuedChanges = 0;
  private draining = false;
  private paused = false;
  private statusTimer: ReturnType<typeof setInterval> | null = null;
  private stopping: Promise<void> | null = null;
  private onStopped: ((reason: string) => void) | null = null;

  constructor(private readonly opts: WalStreamOptions) {
    this.assembler = new TxAssembler(opts.projectId);
  }

  /** Called once when the stream ends for any reason other than stop(). */
  onEnd(fn: (reason: string) => void): void {
    this.onStopped = fn;
  }

  get pid(): number | undefined {
    return this.conn?.processId;
  }

  async start(): Promise<void> {
    if (this.state !== 'idle') throw new Error(`stream already ${this.state}`);
    this.state = 'starting';
    const { projectId, slot, temporary } = this.opts;
    const conn = (this.opts.connectionFactory ?? ((t, a) => new ReplicationConnection(t, a)))(
      this.opts.target,
      `bf-wal-${projectId}`.slice(0, 63),
    );
    this.conn = conn;
    conn.on('error', (err: Error) => this.fail(`connection error: ${err.message}`));
    conn.on('end', () => this.fail('connection ended'));
    try {
      await conn.connect();
      const sys = await conn.identifySystem();
      this.lastServerLsn = sys.xlogpos;
      const existing = await conn.slotInfo(slot);
      let gapReason: string | null = null;
      if (existing) {
        if (existing.active) throw new Error(`slot ${slot} is in use by another connection`);
        this.ackedLsn = existing.confirmedFlushLsn ?? 0n;
      } else {
        const timeout = this.opts.slotCreateTimeoutMs ?? WAL_LIMITS.slotCreateTimeoutMs;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const created = await Promise.race([
          conn.createSlot(slot, temporary),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error(`slot creation waited more than ${timeout} ms for older transactions`)), timeout);
          }),
        ]).finally(() => timer && clearTimeout(timer));
        this.ackedLsn = created.consistentPoint;
        gapReason = temporary ? 'stream_started' : 'slot_created';
      }
      conn.on('data', (buf: Buffer) => this.onData(buf));
      const { done } = conn.start({ slot, startLsn: 0n, publications: this.opts.publications, streaming: this.opts.streaming ?? true });
      done.then(
        () => this.fail('replication ended by the server'),
        (err: Error) => this.fail(`replication failed: ${err?.message ?? err}`),
      );
      this.statusTimer = setInterval(() => this.sendStatus(false), this.opts.statusIntervalMs ?? WAL_LIMITS.statusIntervalMs);
      this.statusTimer.unref?.();
      this.state = 'live';
      this.startedAt = new Date();
      this.opts.logger.log(`wal stream for ${projectId} live on ${slot} from ${lsnToString(this.ackedLsn)}${temporary ? ' (temporary slot)' : ''}`);
      if (gapReason) await this.announceGap(gapReason);
    } catch (err: any) {
      this.state = 'failed';
      this.lastError = err?.message ?? String(err);
      await conn.close();
      this.conn = null;
      throw err;
    }
  }

  private async announceGap(reason: string): Promise<void> {
    this.lastGap = { at: new Date(), reason };
    for (const sink of this.opts.sinks) {
      try {
        await sink.gap?.(this.opts.projectId, reason);
      } catch (err: any) {
        this.opts.logger.warn(`gap announcement by ${sink.name} failed: ${err?.message}`);
      }
    }
  }

  private onData(buf: Buffer): void {
    if (this.state !== 'live') return;
    try {
      const msg = parseCopyData(buf);
      if (msg.tag === 'keepalive') {
        if (msg.walEnd > this.lastServerLsn) this.lastServerLsn = msg.walEnd;
        if (msg.replyRequested) this.sendStatus(true);
        return;
      }
      if (msg.walEnd > this.lastServerLsn) this.lastServerLsn = msg.walEnd;
      const tx = this.assembler.push(msg.data);
      if (tx) this.enqueue(tx);
    } catch (err: any) {
      this.fail(`decode error: ${err?.message ?? err}`);
    }
  }

  private enqueue(tx: CommittedTransaction): void {
    this.queue.push(tx);
    this.queuedChanges += tx.changes.length;
    const max = this.opts.maxQueuedChanges ?? WAL_LIMITS.maxQueuedChanges;
    if (!this.paused && this.queuedChanges + this.assembler.heldChanges > max) {
      this.paused = true;
      this.conn?.pause();
    }
    void this.drain();
  }

  private async drain(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      while (this.queue.length && this.state === 'live') {
        const tx = this.queue[0];
        for (const sink of this.opts.sinks) await sink.handle(tx);
        this.queue.shift();
        this.queuedChanges -= tx.changes.length;
        this.events += tx.changes.length;
        if (tx.endLsn > this.ackedLsn) this.ackedLsn = tx.endLsn;
        const max = this.opts.maxQueuedChanges ?? WAL_LIMITS.maxQueuedChanges;
        if (this.paused && this.queuedChanges + this.assembler.heldChanges < max / 2) {
          this.paused = false;
          this.conn?.resume();
        }
      }
    } catch (err: any) {
      this.fail(`sink failed: ${err?.message ?? err}`);
    } finally {
      this.draining = false;
    }
  }

  /**
   * Report progress. While nothing is queued or half-assembled, the server's last position is safe to
   * confirm too, so an idle database's slot keeps advancing (plan 2.4) instead of holding WAL.
   */
  private sendStatus(replyNow: boolean): void {
    if (this.state !== 'live' || !this.conn) return;
    if (this.queue.length === 0 && this.assembler.idle() && this.lastServerLsn > this.ackedLsn) {
      this.ackedLsn = this.lastServerLsn;
    }
    try {
      this.conn.sendStatus(this.ackedLsn, replyNow);
    } catch (err: any) {
      this.fail(`status update failed: ${err?.message ?? err}`);
    }
  }

  private fail(reason: string): void {
    if (this.state === 'stopping' || this.state === 'stopped' || this.state === 'failed') return;
    this.lastError = reason;
    this.opts.logger.warn(`wal stream for ${this.opts.projectId} stopped: ${reason}`);
    void this.shutdown('failed').then(() => this.onStopped?.(reason));
  }

  /** Stop on purpose: final acknowledgement, close the connection (a temporary slot goes with it). */
  stop(): Promise<void> {
    return this.shutdown('stopped');
  }

  private shutdown(final: 'stopped' | 'failed'): Promise<void> {
    if (this.stopping) return this.stopping;
    const wasLive = this.state === 'live';
    this.state = 'stopping';
    this.stopping = (async () => {
      if (this.statusTimer) clearInterval(this.statusTimer);
      this.statusTimer = null;
      if (wasLive && final === 'stopped' && this.conn) {
        try {
          this.conn.sendStatus(this.ackedLsn);
        } catch {
          /* closing anyway */
        }
      }
      await this.conn?.close();
      this.conn = null;
      this.queue = [];
      this.queuedChanges = 0;
      this.state = final;
    })();
    return this.stopping;
  }
}
