import type { CommittedTransaction, RelationInfo } from './change-sink';
import { decodeTuple, keyOf, parsersForProject } from './pg-value-codec';
import { mapTransaction, walEventId } from './wal-event-mapper';
import { RealtimeSink } from './realtime-sink';
import type { TupleValue } from './pgoutput-parser';

const t = (v: string | null | 'u'): TupleValue => (v === null ? { kind: 'null' } : v === 'u' ? { kind: 'unchanged' } : { kind: 'text', value: v });
const row = (...vs: (string | null)[]) => vs.map((v) => t(v as any));

const orders: RelationInfo = {
  relationId: 1,
  schema: 'public',
  name: 'orders',
  replicaIdentity: 'd',
  columns: [
    { key: true, name: 'id', typeOid: 20, typeMod: -1 },
    { key: false, name: 'note', typeOid: 25, typeMod: -1 },
    { key: false, name: 'amount', typeOid: 1700, typeMod: -1 },
    { key: false, name: 'at', typeOid: 1184, typeMod: -1 },
    { key: false, name: 'tags', typeOid: 1009, typeMod: -1 },
    { key: false, name: 'meta', typeOid: 3802, typeMod: -1 },
  ],
};
const posts: RelationInfo = { ...orders, relationId: 2, schema: 'nosql', name: 'posts', columns: [orders.columns[0], { key: false, name: 'data', typeOid: 3802, typeMod: -1 }] };
const hidden: RelationInfo = { ...orders, relationId: 3, schema: 'auth', name: 'users' };

function tx(changes: CommittedTransaction['changes'], extra: Partial<CommittedTransaction> = {}): CommittedTransaction {
  return { projectId: 'p1', xid: 7, commitLsn: 0x10n, endLsn: 0x18n, commitTime: new Date('2026-12-15T10:00:00Z'), changes, ...extra };
}

describe('pg value codec', () => {
  it('converts like the REST API: bigint as number while safe, numeric as string, timestamptz as Date, arrays, json', () => {
    const { row: r, unchanged } = decodeTuple(
      orders.columns,
      row('42', 'hi', '12.50', '2026-12-15 10:00:00+00', '{a,"b c"}', '{"k":[1,2]}'),
    );
    expect(r).toEqual({ id: 42, note: 'hi', amount: '12.50', at: new Date('2026-12-15T10:00:00Z'), tags: ['a', 'b c'], meta: { k: [1, 2] } });
    expect(unchanged).toEqual([]);
    expect(decodeTuple(orders.columns, row('9007199254740993')).row.id).toBe('9007199254740993');
  });

  it('PostgREST value formats when the project switched them on', () => {
    const p = parsersForProject({ restPostgrestTypes: true });
    const { row: r } = decodeTuple(orders.columns, row('1', null, '12.50', '2026-12-15 10:00:00+00'), p);
    expect(r).toEqual({ id: 1, note: null, amount: 12.5, at: '2026-12-15T10:00:00+00:00' });
  });

  it('reports unchanged TOAST columns and reads the key', () => {
    const d = decodeTuple(orders.columns, [t('5'), t('u'), t(null)]);
    expect(d.unchanged).toEqual(['note']);
    expect(keyOf(orders.columns, d.row)).toEqual({ id: 5 });
    expect(keyOf([{ key: false, name: 'a', typeOid: 25, typeMod: -1 }], { a: 1 })).toBeNull();
  });
});

describe('mapTransaction', () => {
  it('INSERT / UPDATE / DELETE as the API path would publish them', () => {
    const { events } = mapTransaction(
      tx([
        { op: 'insert', relation: orders, new: row('1', 'a') },
        { op: 'update', relation: orders, new: row('1', 'b') },
        { op: 'delete', relation: orders, oldKind: 'O', old: row('1', 'b') },
      ]),
    );
    expect(events.map((e) => e.channel)).toEqual(['table:orders', 'table:orders', 'table:orders']);
    const [i, u, d] = events.map((e) => e.event);
    expect(i).toMatchObject({ type: 'INSERT', kind: 'table', entity: 'orders', new: { id: 1, note: 'a' }, old: null, commitTimestamp: '2026-12-15T10:00:00.000Z' });
    expect(u).toMatchObject({ type: 'UPDATE', new: { id: 1, note: 'b' }, old: { id: 1 } });
    expect(d).toMatchObject({ type: 'DELETE', new: null, old: { id: 1, note: 'b' } });
    expect(d.oldKeyOnly).toBeUndefined();
    expect(i.upsert).toBeUndefined();
  });

  it('UPDATE with a changed key carries the old key; identity FULL carries the old row and fills unchanged values', () => {
    const [k] = mapTransaction(tx([{ op: 'update', relation: orders, oldKind: 'K', old: row('1', null), new: row('2', 'x') }])).events;
    expect(k.event.old).toEqual({ id: 1 });
    const [f] = mapTransaction(tx([{ op: 'update', relation: orders, oldKind: 'O', old: row('1', 'big'), new: [t('1'), t('u')] }])).events;
    expect(f.event.new).toEqual({ id: 1, note: 'big' });
    expect(f.event.old).toEqual({ id: 1, note: 'big' });
    expect(f.event.partial).toBeUndefined();
  });

  it('an unchanged value without identity FULL is reported as partial', () => {
    const [e] = mapTransaction(tx([{ op: 'update', relation: orders, new: [t('1'), t('u')] }])).events;
    expect(e.event.partial).toEqual(['note']);
    expect(e.key).toEqual({ id: 1 });
  });

  it('DELETE without previous values: key only, marked', () => {
    const [e] = mapTransaction(tx([{ op: 'delete', relation: orders, oldKind: 'K', old: row('3', null) }])).events;
    expect(e.event.old).toEqual({ id: 3 });
    expect(e.event.oldKeyOnly).toBe(true);
  });

  it('nosql maps to collections; other schemas are dropped', () => {
    const { events } = mapTransaction(
      tx([
        { op: 'insert', relation: posts, new: row('1', '{"t":1}') },
        { op: 'insert', relation: hidden, new: row('1') },
      ]),
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ channel: 'collection:posts', event: { kind: 'collection', entity: 'posts', new: { id: 1, data: { t: 1 } } } });
  });

  it('only wanted entities become events', () => {
    const { events } = mapTransaction(tx([{ op: 'insert', relation: orders, new: row('1') }, { op: 'insert', relation: posts, new: row('1') }]), {
      wanted: (kind) => kind === 'collection',
    });
    expect(events.map((e) => e.channel)).toEqual(['collection:posts']);
  });

  it('event ids are deterministic per project, commit and position, and shaped like UUIDs', () => {
    const a = mapTransaction(tx([{ op: 'insert', relation: orders, new: row('1') }, { op: 'insert', relation: orders, new: row('2') }])).events;
    const b = mapTransaction(tx([{ op: 'insert', relation: orders, new: row('1') }, { op: 'insert', relation: orders, new: row('2') }])).events;
    expect(a.map((e) => e.event.eventId)).toEqual(b.map((e) => e.event.eventId));
    expect(a[0].event.eventId).not.toBe(a[1].event.eventId);
    expect(a[0].event.eventId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(walEventId('p2', 0x10n, 0)).not.toBe(a[0].event.eventId);
  });

  it('per-transaction cap and dropped counts become skipped', () => {
    const changes = Array.from({ length: 5 }, (_, i) => ({ op: 'insert' as const, relation: orders, new: row(String(i)) }));
    const r = mapTransaction(tx(changes, { dropped: { 'public.orders': 10 } }), { maxPerEntity: 3 });
    expect(r.events).toHaveLength(3);
    expect(r.skipped).toEqual({ 'table:orders': 12 });
  });

  it('a row over the size limit is sent as its key, marked truncated', () => {
    const [e] = mapTransaction(tx([{ op: 'insert', relation: orders, new: row('1', 'x'.repeat(5000)) }]), { maxEventBytes: 1000 }).events;
    expect(e.event).toMatchObject({ type: 'INSERT', new: { id: 1 }, old: null, truncated: true });
  });

  it('TRUNCATE is reported per wanted entity, not as row events', () => {
    const r = mapTransaction(tx([{ op: 'truncate', relations: [orders, hidden] }]));
    expect(r.events).toHaveLength(0);
    expect(r.truncated).toEqual(['table:orders']);
  });
});

describe('RealtimeSink', () => {
  function build(over: Partial<ConstructorParameters<typeof RealtimeSink>[0]> = {}) {
    const fanout = { publish: jest.fn() };
    const isEnabled = jest.fn(async (_p: string, kind: string, entity: string) => kind === 'table' && entity === 'orders');
    let now = 1_000_000;
    const sink = new RealtimeSink({ fanout, isEnabled, parsers: () => parsersForProject({}), now: () => now, ...over } as any);
    return { sink, fanout, isEnabled, tick: (ms: number) => (now += ms) };
  }

  it('publishes data changes of bound entities only, through the fan-out', async () => {
    const { sink, fanout } = build();
    await sink.handle(tx([{ op: 'insert', relation: orders, new: row('1', 'a') }, { op: 'insert', relation: posts, new: row('1') }]));
    expect(fanout.publish).toHaveBeenCalledTimes(1);
    expect(fanout.publish.mock.calls[0][0]).toMatchObject({ kind: 'data_change', projectId: 'p1', channel: 'table:orders', event: { type: 'INSERT', new: { id: 1, note: 'a' } } });
  });

  it('does nothing when no entity of the transaction is bound', async () => {
    const { sink, fanout } = build({ isEnabled: jest.fn(async () => false) } as any);
    await sink.handle(tx([{ op: 'insert', relation: orders, new: row('1') }]));
    expect(fanout.publish).not.toHaveBeenCalled();
  });

  it('announces skipped changes and truncates as warning frames', async () => {
    const { sink, fanout } = build();
    await sink.handle(tx([{ op: 'truncate', relations: [orders] }], { dropped: { 'public.orders': 4 } }));
    const frames = fanout.publish.mock.calls.map(([m]) => m);
    expect(frames).toEqual([
      expect.objectContaining({ kind: 'system', channel: 'table:orders', event: { frame: 'warning', data: expect.objectContaining({ code: 'changes_skipped', count: 4 }) } }),
      expect.objectContaining({ kind: 'system', channel: 'table:orders', event: { frame: 'warning', data: expect.objectContaining({ code: 'table_truncated' }) } }),
    ]);
  });

  it('rate limit: the burst passes, the rest is announced once', async () => {
    const { sink, fanout } = build({ eventsPerSecond: 2, burst: 3 } as any);
    const changes = Array.from({ length: 10 }, (_, i) => ({ op: 'insert' as const, relation: orders, new: row(String(i)) }));
    await sink.handle(tx(changes));
    const data = fanout.publish.mock.calls.filter(([m]) => m.kind === 'data_change');
    const warn = fanout.publish.mock.calls.filter(([m]) => m.kind === 'system');
    expect(data).toHaveLength(3);
    expect(warn).toHaveLength(1);
    expect(warn[0][0].event.data).toMatchObject({ code: 'changes_skipped', reason: 'rate_limit', count: 7 });
  });

  it('fills unchanged values by key when it can', async () => {
    const fillUnchanged = jest.fn(async () => ({ note: 'from table' }));
    const { sink, fanout } = build({ fillUnchanged } as any);
    await sink.handle(tx([{ op: 'update', relation: orders, new: [t('1'), t('u')] }]));
    expect(fillUnchanged).toHaveBeenCalledWith('p1', 'table', 'orders', { id: 1 }, ['note']);
    const ev = fanout.publish.mock.calls[0][0].event;
    expect(ev.new).toEqual({ id: 1, note: 'from table' });
    expect(ev.partial).toBeUndefined();
  });

  it('gap is a project-wide stream_gap warning', () => {
    const { sink, fanout } = build();
    sink.gap('p1', 'slot_created');
    expect(fanout.publish).toHaveBeenCalledWith({
      kind: 'system',
      projectId: 'p1',
      channel: '*',
      event: { frame: 'warning', data: expect.objectContaining({ code: 'stream_gap', reason: 'slot_created' }) },
    });
  });
});
