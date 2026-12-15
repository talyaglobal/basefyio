import {
  dateToPgTimestamp,
  lsnFromString,
  lsnToString,
  parseCopyData,
  parsePgOutput,
  pgTimestampToDate,
  standbyStatusUpdate,
} from './pgoutput-parser';
import { fx } from './wal-fixtures';
import { TxAssembler } from './wal-stream';

const T0 = dateToPgTimestamp(new Date('2026-12-15T10:00:00.000Z'));

describe('LSN and timestamps', () => {
  it('round-trips LSNs in Postgres notation', () => {
    expect(lsnToString(0x16b374d848n)).toBe('16/B374D848');
    expect(lsnFromString('16/B374D848')).toBe(0x16b374d848n);
    expect(lsnFromString('DB/A372830')).toBe(0xdb0a372830n);
    expect(lsnToString(0n)).toBe('0/0');
    expect(() => lsnFromString('nope')).toThrow();
  });

  it('converts the Postgres epoch', () => {
    expect(pgTimestampToDate(0n).toISOString()).toBe('2000-01-01T00:00:00.000Z');
    expect(pgTimestampToDate(T0).toISOString()).toBe('2026-12-15T10:00:00.000Z');
  });
});

describe('replication envelope', () => {
  it('reads XLogData and keepalive', () => {
    const w = parseCopyData(fx.xlog(10n, 20n, Buffer.from('abc')));
    expect(w).toMatchObject({ tag: 'xlog', walStart: 10n, walEnd: 20n });
    expect((w as any).data.toString()).toBe('abc');
    expect(parseCopyData(fx.keepalive(99n, true))).toEqual({ tag: 'keepalive', walEnd: 99n, sendTime: 0n, replyRequested: true });
    expect(() => parseCopyData(Buffer.from('z'))).toThrow(/unknown replication message/);
  });

  it('writes a 34-byte standby status update', () => {
    const b = standbyStatusUpdate(5n, 6n, 7n, new Date('2000-01-01T00:00:01Z'), true);
    expect(b.length).toBe(34);
    expect(b[0]).toBe(0x72);
    expect(b.readBigUInt64BE(1)).toBe(5n);
    expect(b.readBigUInt64BE(9)).toBe(6n);
    expect(b.readBigUInt64BE(17)).toBe(7n);
    expect(b.readBigInt64BE(25)).toBe(1_000_000n);
    expect(b[33]).toBe(1);
  });
});

describe('parsePgOutput', () => {
  it('Begin and Commit', () => {
    expect(parsePgOutput(fx.begin(100n, T0, 42))).toEqual({ tag: 'begin', finalLsn: 100n, commitTime: T0, xid: 42 });
    expect(parsePgOutput(fx.commit(100n, 108n, T0))).toEqual({ tag: 'commit', flags: 0, commitLsn: 100n, endLsn: 108n, commitTime: T0 });
  });

  it('Relation with key flags, type OIDs and typmod', () => {
    const m = parsePgOutput(
      fx.relation(16384, 'public', 'orders', 'd', [
        { name: 'id', oid: 20, key: true },
        { name: 'note', oid: 25 },
        { name: 'amount', oid: 1700, mod: 655366 },
      ]),
    );
    expect(m).toEqual({
      tag: 'relation',
      relationId: 16384,
      schema: 'public',
      name: 'orders',
      replicaIdentity: 'd',
      columns: [
        { key: true, name: 'id', typeOid: 20, typeMod: -1 },
        { key: false, name: 'note', typeOid: 25, typeMod: -1 },
        { key: false, name: 'amount', typeOid: 1700, typeMod: 655366 },
      ],
    });
  });

  it('Insert with null, unchanged and text values (UTF-8)', () => {
    const m = parsePgOutput(fx.insert(1, ['7', null, 'u', 'çağrı ✓']));
    expect(m).toEqual({
      tag: 'insert',
      relationId: 1,
      new: [{ kind: 'text', value: '7' }, { kind: 'null' }, { kind: 'unchanged' }, { kind: 'text', value: 'çağrı ✓' }],
    });
  });

  it('Update without old, with key, with full old row', () => {
    expect(parsePgOutput(fx.update(1, ['1', 'b']))).toEqual({ tag: 'update', relationId: 1, new: [{ kind: 'text', value: '1' }, { kind: 'text', value: 'b' }] });
    const k = parsePgOutput(fx.update(1, ['2', 'b'], { kind: 'K', cols: ['1', null] })) as any;
    expect(k.oldKind).toBe('K');
    expect(k.old).toEqual([{ kind: 'text', value: '1' }, { kind: 'null' }]);
    const o = parsePgOutput(fx.update(1, ['1', 'b'], { kind: 'O', cols: ['1', 'a'] })) as any;
    expect(o.oldKind).toBe('O');
    expect(o.old[1]).toEqual({ kind: 'text', value: 'a' });
  });

  it('Delete and Truncate', () => {
    expect(parsePgOutput(fx.delete(3, 'K', ['9', null]))).toEqual({
      tag: 'delete',
      relationId: 3,
      oldKind: 'K',
      old: [{ kind: 'text', value: '9' }, { kind: 'null' }],
    });
    expect(parsePgOutput(fx.truncate([3, 4]))).toEqual({ tag: 'truncate', options: 0, relationIds: [3, 4] });
  });

  it('change messages inside a stream carry the xid first', () => {
    expect(parsePgOutput(fx.insert(1, ['1'], 777), true)).toMatchObject({ tag: 'insert', xid: 777, relationId: 1 });
    expect(parsePgOutput(fx.relation(9, 'public', 't', 'f', [{ name: 'a', oid: 23 }], 777), true)).toMatchObject({ tag: 'relation', xid: 777, relationId: 9 });
  });

  it('stream control messages', () => {
    expect(parsePgOutput(fx.streamStart(5, true))).toEqual({ tag: 'stream_start', xid: 5, firstSegment: true });
    expect(parsePgOutput(fx.streamStop())).toEqual({ tag: 'stream_stop' });
    expect(parsePgOutput(fx.streamCommit(5, 10n, 11n, T0))).toEqual({ tag: 'stream_commit', xid: 5, flags: 0, commitLsn: 10n, endLsn: 11n, commitTime: T0 });
    expect(parsePgOutput(fx.streamAbort(5, 6))).toEqual({ tag: 'stream_abort', xid: 5, subXid: 6 });
  });

  it('rejects unknown and short messages', () => {
    expect(() => parsePgOutput(Buffer.from('Z'))).toThrow(/unknown pgoutput message/);
    expect(() => parsePgOutput(fx.insert(1, ['abc']).subarray(0, 12))).toThrow();
  });
});

describe('TxAssembler', () => {
  const rel = fx.relation(1, 'public', 'orders', 'd', [{ name: 'id', oid: 23, key: true }, { name: 'v', oid: 25 }]);

  it('assembles a committed transaction in order', () => {
    const a = new TxAssembler('p1');
    expect(a.push(fx.begin(200n, T0, 1))).toBeNull();
    a.push(rel);
    a.push(fx.insert(1, ['1', 'a']));
    a.push(fx.update(1, ['1', 'b']));
    a.push(fx.delete(1, 'K', ['1', null]));
    expect(a.idle()).toBe(false);
    const tx = a.push(fx.commit(200n, 208n, T0))!;
    expect(tx).toMatchObject({ projectId: 'p1', xid: 1, commitLsn: 200n, endLsn: 208n });
    expect(tx.commitTime.toISOString()).toBe('2026-12-15T10:00:00.000Z');
    expect(tx.changes.map((c) => c.op)).toEqual(['insert', 'update', 'delete']);
    expect(a.idle()).toBe(true);
    expect(a.heldChanges).toBe(0);
  });

  it('caps changes per relation per transaction and counts the rest', () => {
    const a = new TxAssembler('p1', 2);
    a.push(fx.begin(1n, T0, 1));
    a.push(rel);
    for (let i = 0; i < 5; i++) a.push(fx.insert(1, [String(i), 'x']));
    const tx = a.push(fx.commit(1n, 2n, T0))!;
    expect(tx.changes).toHaveLength(2);
    expect(tx.dropped).toEqual({ 'public.orders': 3 });
  });

  it('streamed transaction: chunks are kept until Stream Commit', () => {
    const a = new TxAssembler('p1');
    a.push(fx.streamStart(50));
    a.push(fx.relation(1, 'public', 'orders', 'd', [{ name: 'id', oid: 23, key: true }, { name: 'v', oid: 25 }], 50));
    a.push(fx.insert(1, ['1', 'a'], 50));
    a.push(fx.streamStop());
    expect(a.idle()).toBe(false);
    // A small transaction committed in between, outside the stream.
    a.push(fx.begin(90n, T0, 60));
    a.push(fx.insert(1, ['9', 'z']));
    const small = a.push(fx.commit(90n, 91n, T0))!;
    expect(small.xid).toBe(60);
    a.push(fx.streamStart(50, false));
    a.push(fx.insert(1, ['2', 'b'], 50));
    a.push(fx.streamStop());
    const tx = a.push(fx.streamCommit(50, 100n, 108n, T0))!;
    expect(tx.xid).toBe(50);
    expect(tx.changes).toHaveLength(2);
    expect(a.idle()).toBe(true);
  });

  it('streamed transaction: a subtransaction abort drops its changes and what followed', () => {
    const a = new TxAssembler('p1');
    a.push(rel);
    a.push(fx.streamStart(50));
    a.push(fx.insert(1, ['1', 'keep'], 50));
    a.push(fx.insert(1, ['2', 'sub'], 51));
    a.push(fx.insert(1, ['3', 'child'], 52));
    a.push(fx.streamStop());
    a.push(fx.streamAbort(50, 51));
    a.push(fx.streamStart(50, false));
    a.push(fx.insert(1, ['4', 'later'], 50));
    a.push(fx.streamStop());
    const tx = a.push(fx.streamCommit(50, 1n, 2n, T0))!;
    expect(tx.changes.map((c: any) => c.new[1].value)).toEqual(['keep', 'later']);
    expect(a.heldChanges).toBe(0);
  });

  it('streamed transaction: a top-level abort drops everything', () => {
    const a = new TxAssembler('p1');
    a.push(rel);
    a.push(fx.streamStart(50));
    a.push(fx.insert(1, ['1', 'x'], 50));
    a.push(fx.streamStop());
    expect(a.push(fx.streamAbort(50, 50))).toBeNull();
    expect(a.idle()).toBe(true);
    expect(a.heldChanges).toBe(0);
  });

  it('refuses a change for a relation it never saw', () => {
    const a = new TxAssembler('p1');
    a.push(fx.begin(1n, T0, 1));
    expect(() => a.push(fx.insert(99, ['1']))).toThrow(/unknown relation/);
  });
});
