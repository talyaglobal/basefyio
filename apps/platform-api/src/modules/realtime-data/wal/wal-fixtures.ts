/**
 * Byte builders for pgoutput fixtures (tests only). They write exactly the layouts of the PostgreSQL 16
 * "Logical Replication Message Formats" page, so the parser is checked against the documented bytes.
 */
export class Bytes {
  private parts: Buffer[] = [];
  ch(c: string) {
    this.parts.push(Buffer.from(c, 'latin1'));
    return this;
  }
  u8(n: number) {
    const b = Buffer.alloc(1);
    b.writeUInt8(n);
    this.parts.push(b);
    return this;
  }
  i16(n: number) {
    const b = Buffer.alloc(2);
    b.writeInt16BE(n);
    this.parts.push(b);
    return this;
  }
  i32(n: number) {
    const b = Buffer.alloc(4);
    b.writeInt32BE(n);
    this.parts.push(b);
    return this;
  }
  u32(n: number) {
    const b = Buffer.alloc(4);
    b.writeUInt32BE(n);
    this.parts.push(b);
    return this;
  }
  u64(n: bigint) {
    const b = Buffer.alloc(8);
    b.writeBigUInt64BE(n);
    this.parts.push(b);
    return this;
  }
  cstr(s: string) {
    this.parts.push(Buffer.from(s, 'utf8'), Buffer.from([0]));
    return this;
  }
  raw(b: Buffer) {
    this.parts.push(b);
    return this;
  }
  build(): Buffer {
    return Buffer.concat(this.parts);
  }
}

export type Col = null | 'u' | string;

export function tupleBytes(cols: Col[]): Buffer {
  const b = new Bytes().i16(cols.length);
  for (const c of cols) {
    if (c === null) b.ch('n');
    else if (c === 'u') b.ch('u');
    else {
      const v = Buffer.from(c, 'utf8');
      b.ch('t').i32(v.length).raw(v);
    }
  }
  return b.build();
}

const x = (b: Bytes, xid?: number) => (xid !== undefined ? b.u32(xid) : b);

export const fx = {
  begin: (finalLsn: bigint, commitTime: bigint, xid: number) => new Bytes().ch('B').u64(finalLsn).u64(commitTime).u32(xid).build(),
  commit: (commitLsn: bigint, endLsn: bigint, commitTime: bigint) => new Bytes().ch('C').u8(0).u64(commitLsn).u64(endLsn).u64(commitTime).build(),
  relation: (
    id: number,
    schema: string,
    name: string,
    identity: string,
    cols: { name: string; oid: number; key?: boolean; mod?: number }[],
    xid?: number,
  ) => {
    const b = x(new Bytes().ch('R'), xid).u32(id).cstr(schema).cstr(name).ch(identity).i16(cols.length);
    for (const c of cols) b.u8(c.key ? 1 : 0).cstr(c.name).u32(c.oid).i32(c.mod ?? -1);
    return b.build();
  },
  insert: (rel: number, cols: Col[], xid?: number) => x(new Bytes().ch('I'), xid).u32(rel).ch('N').raw(tupleBytes(cols)).build(),
  update: (rel: number, cols: Col[], old?: { kind: 'K' | 'O'; cols: Col[] }, xid?: number) => {
    const b = x(new Bytes().ch('U'), xid).u32(rel);
    if (old) b.ch(old.kind).raw(tupleBytes(old.cols));
    return b.ch('N').raw(tupleBytes(cols)).build();
  },
  delete: (rel: number, kind: 'K' | 'O', cols: Col[], xid?: number) => x(new Bytes().ch('D'), xid).u32(rel).ch(kind).raw(tupleBytes(cols)).build(),
  truncate: (rels: number[], xid?: number) => {
    const b = x(new Bytes().ch('T'), xid).i32(rels.length).u8(0);
    for (const r of rels) b.u32(r);
    return b.build();
  },
  streamStart: (xid: number, first = true) => new Bytes().ch('S').u32(xid).u8(first ? 1 : 0).build(),
  streamStop: () => new Bytes().ch('E').build(),
  streamCommit: (xid: number, commitLsn: bigint, endLsn: bigint, commitTime: bigint) =>
    new Bytes().ch('c').u32(xid).u8(0).u64(commitLsn).u64(endLsn).u64(commitTime).build(),
  streamAbort: (xid: number, subXid: number) => new Bytes().ch('A').u32(xid).u32(subXid).build(),
  xlog: (walStart: bigint, walEnd: bigint, data: Buffer) => new Bytes().ch('w').u64(walStart).u64(walEnd).u64(0n).raw(data).build(),
  keepalive: (walEnd: bigint, reply: boolean) => new Bytes().ch('k').u64(walEnd).u64(0n).u8(reply ? 1 : 0).build(),
};
