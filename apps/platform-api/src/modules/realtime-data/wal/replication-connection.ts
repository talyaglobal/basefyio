import { EventEmitter } from 'events';
import { Client } from 'pg';
import type { ConnectionOptions } from 'tls';
import { platformPgSsl } from '../../../common/pg/pg-ssl';
import { lsnFromString, lsnToString, standbyStatusUpdate, type Lsn } from './pgoutput-parser';
import { WAL_SLOT_PREFIX } from './wal.constants';

/**
 * One logical replication connection (`replication=database`) to one project database, on
 * node-postgres (plan 2.4, V5). It connects straight to Postgres, never through PgBouncer (plan 0.3).
 *
 * Events: `data` (Buffer, one CopyData payload, already copied), `error`, `end`.
 */
export interface ReplicationTarget {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
  ssl?: boolean | ConnectionOptions | Record<string, unknown>;
}

export interface IdentifySystem {
  systemId: string;
  timeline: number;
  xlogpos: Lsn;
  dbname: string | null;
}

export interface StartOptions {
  slot: string;
  startLsn: Lsn;
  publications: string[];
  /** Ask the server to stream large in-progress transactions (protocol 2, PG 14+). */
  streaming: boolean;
}

/** A timer that never keeps the process alive. */
function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms).unref?.());
}

/** Only our own slot names ever reach SQL text. */
export function assertSlotName(name: string): string {
  if (!name.startsWith(WAL_SLOT_PREFIX) || !/^[a-z0-9_]{1,63}$/.test(name)) throw new Error(`refusing slot name "${name}"`);
  return name;
}

function assertIdent(name: string): string {
  if (!/^[a-z0-9_]{1,63}$/.test(name)) throw new Error(`refusing identifier "${name}"`);
  return name;
}

export class ReplicationConnection extends EventEmitter {
  private client: Client | null = null;
  private copying: Promise<unknown> | null = null;
  private ended = false;

  constructor(
    private readonly target: ReplicationTarget,
    private readonly applicationName: string,
    /** Session settings for the walsender (V6): `wal_sender_timeout`, `logical_decoding_work_mem`. */
    private readonly settings: Record<string, string> = { wal_sender_timeout: '30s', logical_decoding_work_mem: '16MB' },
  ) {
    super();
  }

  async connect(): Promise<void> {
    const options = Object.entries(this.settings)
      .filter(([k, v]) => /^[a-z_]+$/.test(k) && /^[A-Za-z0-9_.]+$/.test(v))
      .map(([k, v]) => `-c ${k}=${v}`)
      // Always pinned: the walsender session is the superuser inside a customer database (security tick 2026-12-16).
      .concat('-c search_path=pg_catalog')
      .join(' ');
    const client = new Client({
      host: this.target.host,
      port: this.target.port,
      user: this.target.user,
      password: this.target.password,
      database: this.target.database,
      ssl: (this.target.ssl ?? platformPgSsl(this.target.host)) as any,
      replication: 'database',
      application_name: this.applicationName,
      ...(options ? { options } : {}),
      connectionTimeoutMillis: 10_000,
    } as any);
    client.on('error', (err) => this.emit('error', err));
    client.on('end', () => {
      this.ended = true;
      this.emit('end');
    });
    await client.connect();
    (client as any).connection.on('copyData', (msg: { chunk: Buffer }) => {
      // The chunk may share memory with the socket buffer: copy before anyone keeps it.
      this.emit('data', Buffer.from(msg.chunk));
    });
    this.client = client;
  }

  private get c(): Client {
    if (!this.client) throw new Error('replication connection is not open');
    return this.client;
  }

  /** Backend pid of the walsender, for the guard's terminate step. */
  get processId(): number | undefined {
    return (this.client as any)?.processID;
  }

  async identifySystem(): Promise<IdentifySystem> {
    const r = await this.c.query('IDENTIFY_SYSTEM');
    const row = r.rows[0];
    return { systemId: String(row.systemid), timeline: Number(row.timeline), xlogpos: lsnFromString(row.xlogpos), dbname: row.dbname ?? null };
  }

  /** A plain SQL query over the replication connection (simple protocol, no parameters). */
  async sql<T = Record<string, unknown>>(text: string): Promise<T[]> {
    return (await this.c.query(text)).rows as T[];
  }

  /** The slot as Postgres knows it, or null. */
  async slotInfo(slot: string): Promise<{ confirmedFlushLsn: Lsn | null; active: boolean; temporary: boolean; database: string } | null> {
    const rows = await this.sql<{ confirmed_flush_lsn: string | null; active: boolean; temporary: boolean; database: string }>(
      `SELECT confirmed_flush_lsn::text, active, temporary, database FROM pg_replication_slots WHERE slot_name = '${assertSlotName(slot)}'`,
    );
    const row = rows[0];
    if (!row) return null;
    return {
      confirmedFlushLsn: row.confirmed_flush_lsn ? lsnFromString(row.confirmed_flush_lsn) : null,
      active: row.active === true || (row.active as unknown) === 't',
      temporary: row.temporary === true || (row.temporary as unknown) === 't',
      database: row.database,
    };
  }

  /**
   * Create the slot. A temporary slot disappears with this connection (used when the server has no
   * `max_slot_wal_keep_size` cap, plan 2.2). Waits for transactions older than the slot (R7): the
   * caller bounds that with a timeout.
   */
  async createSlot(slot: string, temporary: boolean): Promise<{ consistentPoint: Lsn }> {
    const r = await this.c.query(
      `CREATE_REPLICATION_SLOT "${assertSlotName(slot)}"${temporary ? ' TEMPORARY' : ''} LOGICAL pgoutput NOEXPORT_SNAPSHOT`,
    );
    return { consistentPoint: lsnFromString(r.rows[0].consistent_point) };
  }

  async dropSlot(slot: string): Promise<void> {
    await this.c.query(`DROP_REPLICATION_SLOT "${assertSlotName(slot)}" WAIT`);
  }

  /**
   * Enter CopyBoth mode. Resolves once the server accepted the command; the returned promise in
   * `done` settles when the copy ends (stop(), the server ending it, or an error).
   */
  start(opts: StartOptions): { done: Promise<unknown> } {
    const pubs = opts.publications.map((p) => `"${assertIdent(p)}"`).join(',');
    const params = [`proto_version '2'`, `publication_names '${pubs}'`, ...(opts.streaming ? [`streaming 'on'`] : [])];
    const text = `START_REPLICATION SLOT "${assertSlotName(opts.slot)}" LOGICAL ${lsnToString(opts.startLsn)} (${params.join(', ')})`;
    const done = this.c.query(text);
    this.copying = done;
    done.catch(() => undefined);
    return { done };
  }

  /** Standby status update: everything up to `lsn` is handled and may be released by the server. */
  sendStatus(lsn: Lsn, replyNow = false): void {
    if (!this.client || this.ended) return;
    (this.client as any).connection.sendCopyFromChunk(standbyStatusUpdate(lsn, lsn, lsn, Date.now(), replyNow));
  }

  /** Backpressure: stop reading the socket; Postgres stops sending once its buffers fill. */
  pause(): void {
    (this.client as any)?.connection?.stream?.pause?.();
  }

  resume(): void {
    (this.client as any)?.connection?.stream?.resume?.();
  }

  /** End the copy (CopyDone) and close. Never throws. */
  async close(): Promise<void> {
    const client = this.client;
    if (!client) return;
    this.client = null;
    try {
      if (this.copying && !this.ended) {
        (client as any).connection.endCopyFrom();
        await Promise.race([this.copying.catch(() => undefined), sleep(2_000)]);
      }
    } catch {
      /* closing anyway */
    }
    try {
      await Promise.race([client.end(), sleep(2_000)]);
    } catch {
      /* already gone */
    }
  }
}
