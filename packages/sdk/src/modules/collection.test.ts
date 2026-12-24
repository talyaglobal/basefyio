import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient, CollectionClient } from '../index.js';

/** findOne / findMany and the bf.db proxy against a mocked fetch. */

let urls: string[];
let answer: { status: number; body: unknown };

beforeEach(() => {
  urls = [];
  answer = { status: 200, body: { data: [], count: 0 } };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      urls.push(url);
      return new Response(JSON.stringify(answer.body), {
        status: answer.status,
        headers: { 'content-type': 'application/json' },
      });
    }),
  );
});

afterEach(() => vi.unstubAllGlobals());

const bf = () => createClient({ projectId: 'p1', apiKey: 'k', apiUrl: 'https://api.example.test' });
const doc = (data: Record<string, unknown>) => ({ id: '1', data, created_at: 'x', updated_at: 'x' });
const query = (u: string) => new URL(u).searchParams;

describe('CollectionClient.findOne', () => {
  it('returns the first match using limit=1', async () => {
    answer.body = { data: [doc({ name: 'Batuhan' })], count: 1 };
    const { data, error } = await bf().db.users.findOne({ name: 'Batuhan' });
    expect(error).toBeNull();
    expect(data?.data).toEqual({ name: 'Batuhan' });
    const u = new URL(urls[0]);
    expect(u.pathname).toBe('/api/rest/v1/collections/users');
    expect(JSON.parse(u.searchParams.get('filter')!)).toEqual({ name: 'Batuhan' });
    expect(u.searchParams.get('limit')).toBe('1');
  });

  it('returns null data, not an error, when nothing matches', async () => {
    const { data, error } = await bf().collection('users').findOne({ name: 'Nobody' });
    expect(data).toBeNull();
    expect(error).toBeNull();
  });

  it('passes a server error through', async () => {
    answer = { status: 500, body: { message: 'boom' } };
    const { data, error } = await bf().db.users.findOne({ a: 1 });
    expect(data).toBeNull();
    expect(error).not.toBeNull();
  });
});

describe('CollectionClient.findMany', () => {
  it('hands back the server list shape { data, count }', async () => {
    answer.body = { data: [doc({ company: 'technoplatz' })], count: 1 };
    const { data } = await bf().db.users.findMany({ company: 'technoplatz' });
    expect(data?.count).toBe(1);
    expect(data?.data).toHaveLength(1);
  });

  it('sends filter with sort, limit, skip and project', async () => {
    answer.body = { data: [doc({ company: 'technoplatz' })], count: 1 };
    const { data } = await bf().db.users.findMany(
      { company: 'technoplatz' },
      { sort: { name: 'asc', age: -1, joined: 'desc' }, limit: 5, skip: 10, project: { name: 1 } },
    );
    expect(data?.data).toHaveLength(1);
    const q = query(urls[0]);
    expect(JSON.parse(q.get('filter')!)).toEqual({ company: 'technoplatz' });
    expect(JSON.parse(q.get('sort')!)).toEqual({ name: 1, age: -1, joined: -1 });
    expect(q.get('limit')).toBe('5');
    expect(q.get('offset')).toBe('10');
    expect(JSON.parse(q.get('project')!)).toEqual({ name: 1 });
  });

  it('works with no arguments', async () => {
    await bf().db.users.findMany();
    expect(new URL(urls[0]).search).toBe('');
  });
});

describe('bf.db proxy', () => {
  it('takes the collection name from the property', async () => {
    await bf().db.orders.findMany({ status: 'open' });
    expect(new URL(urls[0]).pathname).toBe('/api/rest/v1/collections/orders');
  });

  it('exposes the other CollectionClient methods', () => {
    expect(typeof bf().db.posts.insert).toBe('function');
    expect(typeof bf().db.posts.find).toBe('function');
  });

  it('is not thenable, so awaiting bf.db or a collection property is safe', async () => {
    const db = bf().db;
    expect(await db).toBe(db);
    expect((db as any).then).toBeUndefined();
    expect((db as any).toJSON).toBeUndefined();
    expect((db as any)[Symbol.iterator]).toBeUndefined();
    expect(await db.users).toBeInstanceOf(CollectionClient);
  });

  it('refuses writes to the proxy; reserved names stay reachable through collection()', () => {
    const b = bf();
    expect(() => { (b.db as any).x = 1; }).toThrow();
    expect(b.collection('then')).toBeDefined();
  });
});

describe('CollectionClient.on (realtime)', () => {
  interface Stream { params: any; onFrame: (e: string, d: string) => void; close: ReturnType<typeof vi.fn> }
  let streams: Stream[];

  function setup() {
    const client = bf();
    streams = [];
    vi.spyOn(client.realtime, 'openStream').mockImplementation(((params: any, onFrame: any) => {
      const s: Stream = { params, onFrame, close: vi.fn() };
      streams.push(s);
      queueMicrotask(() => onFrame('ready', JSON.stringify({ subscriptionId: 'sub-' + streams.length })));
      return s;
    }) as any);
    return client;
  }
  const change = (type: string, entity: string, extra: Record<string, unknown>) =>
    JSON.stringify({ eventId: 'e' + Math.random(), type, kind: 'collection', entity, new: null, old: null, commitTimestamp: 't', ...extra });
  const row = (id: string, data: Record<string, unknown>) => ({ id, data, created_at: 'x', updated_at: 'x' });
  const last = () => streams[streams.length - 1];

  it('delivers only matching changes to the handler, with type and document', async () => {
    const client = setup();
    const events: any[] = [];
    const sub = client.db.users.on({ company: 'technoplatz' }, (e) => events.push(e));
    await sub.ready;
    expect(streams).toHaveLength(1);
    expect(streams[0].params.channels).toContain('collection:users');

    last().onFrame('data_change', change('INSERT', 'users', { new: row('1', { company: 'technoplatz' }) }));
    last().onFrame('data_change', change('INSERT', 'users', { new: row('2', { company: 'other' }) }));
    last().onFrame('data_change', change('UPDATE', 'users', { new: row('1', { company: 'technoplatz', n: 2 }), old: { id: '1' } }));
    last().onFrame('data_change', change('DELETE', 'users', { old: row('1', { company: 'technoplatz' }) }));
    last().onFrame('data_change', change('INSERT', 'orders', { new: row('9', { company: 'technoplatz' }) }));

    expect(events.map((e) => [e.type, e.document.id])).toEqual([['INSERT', '1'], ['UPDATE', '1'], ['DELETE', '1']]);
    expect(events[1].previous).toEqual({ id: '1' });
    expect(events[0].previous).toBeUndefined();
    sub.unsubscribe();
  });

  it('supports operators and next() without a handler', async () => {
    const client = setup();
    const sub = client.db.users.on({ age: { $gte: 18 }, 'address.city': 'Izmir' });
    await sub.ready;
    last().onFrame('data_change', change('INSERT', 'users', { new: row('1', { age: 10, address: { city: 'Izmir' } }) }));
    last().onFrame('data_change', change('INSERT', 'users', { new: row('2', { age: 30, address: { city: 'Izmir' } }) }));
    const e = await sub.next();
    expect(e.document?.id).toBe('2');
    const pending = sub.next();
    last().onFrame('data_change', change('INSERT', 'users', { new: row('3', { age: 40, address: { city: 'Izmir' } }) }));
    expect((await pending).document?.id).toBe('3');
    sub.unsubscribe();
    await expect(sub.next()).rejects.toThrow('unsubscribed');
  });

  it('with no filter every change of the collection matches', async () => {
    const client = setup();
    const events: any[] = [];
    const sub = client.db.users.on(undefined, (e) => events.push(e));
    await sub.ready;
    last().onFrame('data_change', change('INSERT', 'users', { new: row('1', { a: 1 }) }));
    expect(events).toHaveLength(1);
    sub.unsubscribe();
  });

  it('shares one stream across subscriptions and collections, closing with the last unsubscribe', async () => {
    const client = setup();
    const a: any[] = [];
    const b: any[] = [];
    const s1 = client.db.users.on({}, (e) => a.push(e));
    await s1.ready;
    const s2 = client.db.users.on({ x: 1 }, (e) => b.push(e));
    expect(streams).toHaveLength(1);
    const s3 = client.db.orders.on({}, () => {});
    // a new collection adds its channel to the same logical connection (the stream is re-opened once)
    expect(streams[streams.length - 1].params.channels).toEqual(expect.arrayContaining(['collection:users', 'collection:orders']));
    last().onFrame('data_change', change('INSERT', 'users', { new: row('1', { x: 1 }) }));
    expect(a).toHaveLength(1);
    expect(b).toHaveLength(1);

    s1.unsubscribe();
    last().onFrame('data_change', change('INSERT', 'users', { new: row('2', { x: 1 }) }));
    expect(a).toHaveLength(1);
    expect(b).toHaveLength(2);
    s2.unsubscribe();
    expect(last().close).not.toHaveBeenCalled();
    s3.unsubscribe();
    expect(last().close).toHaveBeenCalled();

    // a later subscription opens a fresh stream
    const before = streams.length;
    client.db.users.on({}, () => {}).unsubscribe();
    expect(streams.length).toBe(before + 1);
  });

  it('rejects an unsupported operator at call time', () => {
    const client = setup();
    expect(() => client.db.users.on({ name: { $like: 'a%' } } as any)).toThrow(TypeError);
    expect(streams).toHaveLength(0);
  });

  it('a throwing handler does not break delivery', async () => {
    const client = setup();
    let n = 0;
    const sub = client.db.users.on({}, () => { n++; throw new Error('x'); });
    await sub.ready;
    last().onFrame('data_change', change('INSERT', 'users', { new: row('1', {}) }));
    last().onFrame('data_change', change('INSERT', 'users', { new: row('2', {}) }));
    expect(n).toBe(2);
    sub.unsubscribe();
  });

  it('then(cb) is a stream listener: runs on every matching change, chains and returns the subscription', async () => {
    const client = setup();
    const a: string[] = [];
    const b: string[] = [];
    const sub = client.db.users.on({ company: 'technoplatz' });
    const ret = sub.then((e) => { a.push(e.document!.id); }).then((e) => { b.push(e.type); });
    expect(ret).toBe(sub);
    await sub.ready;
    last().onFrame('data_change', change('INSERT', 'users', { new: row('1', { company: 'technoplatz' }) }));
    last().onFrame('data_change', change('INSERT', 'users', { new: row('2', { company: 'x' }) }));
    last().onFrame('data_change', change('UPDATE', 'users', { new: row('1', { company: 'technoplatz' }), old: { id: '1' } }));
    last().onFrame('data_change', change('DELETE', 'users', { old: row('1', { company: 'technoplatz' }) }));
    expect(a).toEqual(['1', '1', '1']);
    expect(b).toEqual(['INSERT', 'UPDATE', 'DELETE']);
    sub.unsubscribe();
    last().onFrame('data_change', change('INSERT', 'users', { new: row('3', { company: 'technoplatz' }) }));
    expect(a).toHaveLength(3);
  });

  it('then(cb, onError) and catch(fn) receive what a listener throws; delivery goes on', async () => {
    const client = setup();
    const errs: unknown[] = [];
    let n = 0;
    const sub = client.db.users.on({}).then(() => { n++; throw new Error('boom'); }, (e) => errs.push(e)).catch((e) => errs.push(e));
    await sub.ready;
    last().onFrame('data_change', change('INSERT', 'users', { new: row('1', {}) }));
    last().onFrame('data_change', change('INSERT', 'users', { new: row('2', {}) }));
    expect(n).toBe(2);
    expect(errs).toHaveLength(4);
    sub.unsubscribe();
  });

  it('events before then() are buffered and replayed to every chained listener', async () => {
    const client = setup();
    const sub = client.db.users.on({});
    await sub.ready;
    last().onFrame('data_change', change('INSERT', 'users', { new: row('1', {}) }));
    last().onFrame('data_change', change('INSERT', 'users', { new: row('2', {}) }));
    const a: string[] = [];
    const b: string[] = [];
    sub.then((e) => { a.push(e.document!.id); }).then((e) => { b.push(e.document!.id); });
    await Promise.resolve();
    expect(a).toEqual(['1', '2']);
    expect(b).toEqual(['1', '2']);
    sub.unsubscribe();
  });

  it('the buffer holds 100 events, drops the oldest and warns once', async () => {
    const client = setup();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const sub = client.db.users.on({});
    await sub.ready;
    for (let i = 0; i < 105; i++) last().onFrame('data_change', change('INSERT', 'users', { new: row(String(i), {}) }));
    expect(warn).toHaveBeenCalledTimes(1);
    expect((await sub.next()).document!.id).toBe('5');
    warn.mockRestore();
    sub.unsubscribe();
  });

  it('await sub is safe: resolves once with the next event and does not loop', async () => {
    const client = setup();
    const sub = client.db.users.on({ a: 1 });
    await sub.ready;
    const waiting = (async () => await sub)();
    await Promise.resolve();
    await Promise.resolve();
    last().onFrame('data_change', change('INSERT', 'users', { new: row('1', { a: 1 }) }));
    const first = await waiting;
    expect(first.document!.id).toBe('1');
    // a listener registered afterwards still works: the await did not consume the subscription
    const seen: string[] = [];
    sub.then((e) => { seen.push(e.document!.id); });
    last().onFrame('data_change', change('INSERT', 'users', { new: row('2', { a: 1 }) }));
    expect(seen).toEqual(['2']);
    // Promise.resolve / race go through the same path
    const p = Promise.race([sub, new Promise((r) => setTimeout(() => r('timeout'), 50))]);
    await Promise.resolve();
    await Promise.resolve();
    last().onFrame('data_change', change('INSERT', 'users', { new: row('3', { a: 1 }) }));
    expect(((await p) as any).document.id).toBe('3');
    sub.unsubscribe();
  });

  it('a pending await rejects when the subscription is unsubscribed', async () => {
    const client = setup();
    const sub = client.db.users.on({});
    const waiting = (async () => await sub)();
    sub.unsubscribe();
    await expect(waiting).rejects.toThrow('unsubscribed');
  });

  it('a native non-resolver like console.log is treated as a listener, not an await', async () => {
    const client = setup();
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const sub = client.db.users.on({}).then(console.log);
    await sub.ready;
    last().onFrame('data_change', change('INSERT', 'users', { new: row('1', {}) }));
    last().onFrame('data_change', change('INSERT', 'users', { new: row('2', {}) }));
    expect(log).toHaveBeenCalledTimes(2);
    log.mockRestore();
    sub.unsubscribe();
  });

  it('on stays reachable and the reserved-name guard still holds', () => {
    const client = setup();
    expect(typeof client.db.users.on).toBe('function');
    expect((client.db as any).then).toBeUndefined();
  });
});

describe('bf.tables (PostgreSQL)', () => {
  interface Stream { params: any; onFrame: (e: string, d: string) => void; close: ReturnType<typeof vi.fn> }
  let streams: Stream[];
  let bodies: string[];

  function setup() {
    const client = bf();
    streams = [];
    bodies = [];
    vi.spyOn(client.realtime, 'openStream').mockImplementation(((params: any, onFrame: any) => {
      const s: Stream = { params, onFrame, close: vi.fn() };
      streams.push(s);
      queueMicrotask(() => onFrame('ready', JSON.stringify({ subscriptionId: 's' })));
      return s;
    }) as any);
    return client;
  }
  const change = (type: string, entity: string, extra: Record<string, unknown>) =>
    JSON.stringify({ eventId: 'e', type, kind: 'table', entity, new: null, old: null, commitTimestamp: 't', ...extra });
  const last = () => streams[streams.length - 1];

  it('on() listens to table:<name> and filters rows (flat columns) in the client', async () => {
    const client = setup();
    const seen: any[] = [];
    const sub = client.tables.orders.on({ company: 'technoplatz' }).then((e) => { seen.push([e.type, e.document]); });
    await sub.ready;
    expect(streams[0].params.channels).toContain('table:orders');
    last().onFrame('data_change', change('INSERT', 'orders', { new: { id: 1, company: 'technoplatz' } }));
    last().onFrame('data_change', change('INSERT', 'orders', { new: { id: 2, company: 'other' } }));
    last().onFrame('data_change', change('UPDATE', 'orders', { new: { id: 1, company: 'technoplatz', n: 2 }, old: { id: 1 } }));
    last().onFrame('data_change', change('DELETE', 'orders', { old: { id: 1, company: 'technoplatz' } }));
    // a collection with the same name is a different channel
    last().onFrame('data_change', JSON.stringify({ eventId: 'e', type: 'INSERT', kind: 'collection', entity: 'orders', new: { id: 'x', data: { company: 'technoplatz' } }, old: null, commitTimestamp: 't' }));
    expect(seen.map((x) => [x[0], x[1].id])).toEqual([['INSERT', 1], ['UPDATE', 1], ['DELETE', 1]]);
    sub.unsubscribe();
    expect(last().close).toHaveBeenCalled();
  });

  it('shares one stream with collection subscriptions', async () => {
    const client = setup();
    const t = client.tables.orders.on({});
    const c = client.db.users.on({});
    await c.ready;
    expect(last().params.channels).toEqual(expect.arrayContaining(['table:orders', 'collection:users']));
    t.unsubscribe();
    expect(last().close).not.toHaveBeenCalled();
    c.unsubscribe();
    expect(last().close).toHaveBeenCalled();
  });

  it('findOne / findMany build the query from the filter and options', async () => {
    const client = bf();
    const sqls: Array<{ text: string; params: unknown[] }> = [];
    vi.stubGlobal('fetch', vi.fn(async (_u: string, init: { body?: string }) => {
      sqls.push(JSON.parse(init.body!));
      return new Response(JSON.stringify({ rows: [{ id: 1, name: 'A' }], rowCount: 1, fields: [] }), {
        status: 200, headers: { 'content-type': 'application/json' },
      });
    }));
    const one = await client.tables.users.findOne({ name: 'Batuhan' });
    expect(one.data).toEqual({ id: 1, name: 'A' });
    expect(JSON.stringify(sqls[0])).toMatch(/LIMIT 1/);
    expect(JSON.stringify(sqls[0])).toMatch(/Batuhan/);
    const many = await client.tables.users.findMany({ age: { $gte: 18 } }, { sort: { name: 'desc' }, limit: 5, skip: 10, project: { id: 1, name: 1 } });
    expect(many.data).toHaveLength(1);
    const text = JSON.stringify(sqls[1]);
    expect(text).toMatch(/"id"|id/);
    expect(text).toMatch(/ORDER BY/);
    expect(text).toMatch(/LIMIT 5/);
    expect(text).toMatch(/OFFSET 10/);
    expect(text).toMatch(/>=/);
    await expect(client.tables.users.findMany({ x: { $regex: 'a' } })).rejects.toThrow(TypeError);
  });

  it('keeps the reserved-name guard', () => {
    expect((bf().tables as any).then).toBeUndefined();
  });
});

describe('record ids', () => {
  it('encodes an id, so it cannot reach another address', async () => {
    await bf().collection('users').deleteById('../orders/7?x=1');
    expect(new URL(urls[0]).pathname).toBe('/api/rest/v1/collections/users/..%2Forders%2F7%3Fx%3D1');
  });

  it.each(['', '.', '..', undefined])('refuses %j without a request', async (id) => {
    const users = bf().collection('users');
    for (const run of [
      () => users.findById(id as string),
      () => users.updateById(id as string, {}),
      () => users.replaceById(id as string, {}),
      () => users.deleteById(id as string),
    ]) {
      const { data, error } = await run();
      expect(data).toBeNull();
      expect(error).toEqual({ message: 'A record id is required', status: 400 });
    }
    expect(urls).toEqual([]);
  });
});
