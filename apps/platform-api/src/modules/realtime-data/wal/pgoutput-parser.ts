/**
 * A small pgoutput decoder (logical replication protocol versions 1 and 2, PostgreSQL 14+), plus the
 * replication CopyData envelope ('w' XLogData, 'k' keepalive) and the standby status update we send.
 *
 * Pure functions over Buffers: no I/O, no state. The stream assembles transactions from these
 * messages (wal-stream.ts). Reference: "Logical Replication Message Formats" and "Streaming
 * Replication Protocol" in the PostgreSQL 16 documentation.
 */

export type Lsn = bigint;

/** '16/B374D848' <-> 0x16B374D848n */
export function lsnToString(lsn: Lsn): string {
  return `${(lsn >> 32n).toString(16).toUpperCase()}/${(lsn & 0xffffffffn).toString(16).toUpperCase()}`;
}

export function lsnFromString(s: string): Lsn {
  const m = /^([0-9a-fA-F]{1,8})\/([0-9a-fA-F]{1,8})$/.exec(s.trim());
  if (!m) throw new Error(`invalid LSN "${s}"`);
  return (BigInt(`0x${m[1]}`) << 32n) | BigInt(`0x${m[2]}`);
}

/** Microseconds between the Unix epoch and the PostgreSQL epoch (2000-01-01). */
const PG_EPOCH_OFFSET_US = 946_684_800_000_000n;

export function pgTimestampToDate(us: bigint): Date {
  return new Date(Number((us + PG_EPOCH_OFFSET_US) / 1000n));
}

export function dateToPgTimestamp(d: Date | number): bigint {
  const ms = typeof d === 'number' ? d : d.getTime();
  return BigInt(ms) * 1000n - PG_EPOCH_OFFSET_US;
}

// ── Envelope ────────────────────────────────────────────────

export type CopyDataMessage =
  | { tag: 'xlog'; walStart: Lsn; walEnd: Lsn; sendTime: bigint; data: Buffer }
  | { tag: 'keepalive'; walEnd: Lsn; sendTime: bigint; replyRequested: boolean };

export function parseCopyData(buf: Buffer): CopyDataMessage {
  const t = buf[0];
  if (t === 0x77 /* w */) {
    return {
      tag: 'xlog',
      walStart: buf.readBigUInt64BE(1),
      walEnd: buf.readBigUInt64BE(9),
      sendTime: buf.readBigInt64BE(17),
      data: buf.subarray(25),
    };
  }
  if (t === 0x6b /* k */) {
    return {
      tag: 'keepalive',
      walEnd: buf.readBigUInt64BE(1),
      sendTime: buf.readBigInt64BE(9),
      replyRequested: buf[17] === 1,
    };
  }
  throw new Error(`unknown replication message type 0x${t?.toString(16)}`);
}

/** Standby status update ('r'): written, flushed and applied positions, clock, reply-now flag. */
export function standbyStatusUpdate(written: Lsn, flushed: Lsn, applied: Lsn, now: Date | number = Date.now(), replyNow = false): Buffer {
  const b = Buffer.alloc(34);
  b[0] = 0x72; // r
  b.writeBigUInt64BE(written, 1);
  b.writeBigUInt64BE(flushed, 9);
  b.writeBigUInt64BE(applied, 17);
  b.writeBigInt64BE(dateToPgTimestamp(now), 25);
  b[33] = replyNow ? 1 : 0;
  return b;
}

// ── pgoutput messages ───────────────────────────────────────

export interface RelationColumn {
  /** Part of the replica identity (flag bit 1). */
  key: boolean;
  name: string;
  typeOid: number;
  typeMod: number;
}

/** 'n' null, 'u' unchanged TOAST value (not sent), 't' text, 'b' binary. */
export type TupleValue = { kind: 'null' } | { kind: 'unchanged' } | { kind: 'text'; value: string } | { kind: 'binary'; value: Buffer };

export type PgOutputMessage =
  | { tag: 'begin'; finalLsn: Lsn; commitTime: bigint; xid: number }
  | { tag: 'commit'; flags: number; commitLsn: Lsn; endLsn: Lsn; commitTime: bigint }
  | { tag: 'origin'; lsn: Lsn; name: string }
  | {
      tag: 'relation';
      xid?: number;
      relationId: number;
      schema: string;
      name: string;
      /** 'd' default (primary key), 'n' nothing, 'f' full, 'i' index. */
      replicaIdentity: string;
      columns: RelationColumn[];
    }
  | { tag: 'type'; xid?: number; typeOid: number; schema: string; name: string }
  | { tag: 'insert'; xid?: number; relationId: number; new: TupleValue[] }
  | {
      tag: 'update';
      xid?: number;
      relationId: number;
      /** 'K' key columns only, 'O' the whole old row (identity FULL); absent when the key did not change. */
      oldKind?: 'K' | 'O';
      old?: TupleValue[];
      new: TupleValue[];
    }
  | { tag: 'delete'; xid?: number; relationId: number; oldKind: 'K' | 'O'; old: TupleValue[] }
  | { tag: 'truncate'; xid?: number; options: number; relationIds: number[] }
  | { tag: 'message'; xid?: number; transactional: boolean; lsn: Lsn; prefix: string; content: Buffer }
  | { tag: 'stream_start'; xid: number; firstSegment: boolean }
  | { tag: 'stream_stop' }
  | { tag: 'stream_commit'; xid: number; flags: number; commitLsn: Lsn; endLsn: Lsn; commitTime: bigint }
  | { tag: 'stream_abort'; xid: number; subXid: number };

class Reader {
  pos = 0;
  constructor(private readonly b: Buffer) {}
  u8(): number {
    return this.b.readUInt8(this.pos++);
  }
  i16(): number {
    const v = this.b.readInt16BE(this.pos);
    this.pos += 2;
    return v;
  }
  i32(): number {
    const v = this.b.readInt32BE(this.pos);
    this.pos += 4;
    return v;
  }
  u32(): number {
    const v = this.b.readUInt32BE(this.pos);
    this.pos += 4;
    return v;
  }
  u64(): bigint {
    const v = this.b.readBigUInt64BE(this.pos);
    this.pos += 8;
    return v;
  }
  i64(): bigint {
    const v = this.b.readBigInt64BE(this.pos);
    this.pos += 8;
    return v;
  }
  cstr(): string {
    const end = this.b.indexOf(0, this.pos);
    if (end < 0) throw new Error('unterminated string in pgoutput message');
    const s = this.b.toString('utf8', this.pos, end);
    this.pos = end + 1;
    return s;
  }
  bytes(n: number): Buffer {
    if (n < 0 || this.pos + n > this.b.length) throw new Error('pgoutput message shorter than its length field');
    const v = this.b.subarray(this.pos, this.pos + n);
    this.pos += n;
    return v;
  }
  char(): string {
    return String.fromCharCode(this.u8());
  }
}

function tuple(r: Reader): TupleValue[] {
  const n = r.i16();
  const out: TupleValue[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const k = r.char();
    if (k === 'n') out[i] = { kind: 'null' };
    else if (k === 'u') out[i] = { kind: 'unchanged' };
    else if (k === 't') out[i] = { kind: 'text', value: r.bytes(r.i32()).toString('utf8') };
    else if (k === 'b') out[i] = { kind: 'binary', value: Buffer.from(r.bytes(r.i32())) };
    else throw new Error(`unknown tuple column kind "${k}"`);
  }
  return out;
}

/**
 * Parse one pgoutput message. `inStream` is true between Stream Start and Stream Stop: the change
 * messages then carry the (sub)transaction id first.
 */
export function parsePgOutput(buf: Buffer, inStream = false): PgOutputMessage {
  const r = new Reader(buf);
  const tag = r.char();
  const xid = () => (inStream ? r.u32() : undefined);
  switch (tag) {
    case 'B':
      return { tag: 'begin', finalLsn: r.u64(), commitTime: r.i64(), xid: r.u32() };
    case 'C':
      return { tag: 'commit', flags: r.u8(), commitLsn: r.u64(), endLsn: r.u64(), commitTime: r.i64() };
    case 'O':
      return { tag: 'origin', lsn: r.u64(), name: r.cstr() };
    case 'R': {
      const x = xid();
      const relationId = r.u32();
      const schema = r.cstr();
      const name = r.cstr();
      const replicaIdentity = r.char();
      const n = r.i16();
      const columns: RelationColumn[] = [];
      for (let i = 0; i < n; i++) {
        const flags = r.u8();
        columns.push({ key: (flags & 1) === 1, name: r.cstr(), typeOid: r.u32(), typeMod: r.i32() });
      }
      return { tag: 'relation', ...(x !== undefined ? { xid: x } : {}), relationId, schema, name, replicaIdentity, columns };
    }
    case 'Y': {
      const x = xid();
      return { tag: 'type', ...(x !== undefined ? { xid: x } : {}), typeOid: r.u32(), schema: r.cstr(), name: r.cstr() };
    }
    case 'I': {
      const x = xid();
      const relationId = r.u32();
      const n = r.char();
      if (n !== 'N') throw new Error(`insert without new tuple (${n})`);
      return { tag: 'insert', ...(x !== undefined ? { xid: x } : {}), relationId, new: tuple(r) };
    }
    case 'U': {
      const x = xid();
      const relationId = r.u32();
      let k = r.char();
      let oldKind: 'K' | 'O' | undefined;
      let old: TupleValue[] | undefined;
      if (k === 'K' || k === 'O') {
        oldKind = k;
        old = tuple(r);
        k = r.char();
      }
      if (k !== 'N') throw new Error(`update without new tuple (${k})`);
      return {
        tag: 'update',
        ...(x !== undefined ? { xid: x } : {}),
        relationId,
        ...(oldKind ? { oldKind, old } : {}),
        new: tuple(r),
      };
    }
    case 'D': {
      const x = xid();
      const relationId = r.u32();
      const k = r.char();
      if (k !== 'K' && k !== 'O') throw new Error(`delete without old tuple (${k})`);
      return { tag: 'delete', ...(x !== undefined ? { xid: x } : {}), relationId, oldKind: k, old: tuple(r) };
    }
    case 'T': {
      const x = xid();
      const n = r.i32();
      const options = r.u8();
      const relationIds: number[] = [];
      for (let i = 0; i < n; i++) relationIds.push(r.u32());
      return { tag: 'truncate', ...(x !== undefined ? { xid: x } : {}), options, relationIds };
    }
    case 'M': {
      const x = xid();
      const flags = r.u8();
      const lsn = r.u64();
      const prefix = r.cstr();
      const content = Buffer.from(r.bytes(r.i32()));
      return { tag: 'message', ...(x !== undefined ? { xid: x } : {}), transactional: (flags & 1) === 1, lsn, prefix, content };
    }
    case 'S':
      return { tag: 'stream_start', xid: r.u32(), firstSegment: r.u8() === 1 };
    case 'E':
      return { tag: 'stream_stop' };
    case 'c':
      return { tag: 'stream_commit', xid: r.u32(), flags: r.u8(), commitLsn: r.u64(), endLsn: r.u64(), commitTime: r.i64() };
    case 'A':
      // Protocol 4 adds the abort LSN and time after these; we ask for protocol 2.
      return { tag: 'stream_abort', xid: r.u32(), subXid: r.u32() };
    default:
      throw new Error(`unknown pgoutput message "${tag}"`);
  }
}
