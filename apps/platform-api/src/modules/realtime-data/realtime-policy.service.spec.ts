// The policy filter opens its own small pool per project; the pool is a fake
// that answers the catalogue lookup and the visibility select.
const pg = { pool: null as any };
jest.mock('pg', () => ({
  Pool: jest.fn().mockImplementation(() => pg.pool),
}));

import { Logger } from '@nestjs/common';
import { RealtimePolicyService, columnAccessOf, keepColumns, policyGroupOf } from './realtime-policy.service';
import type { DataChangeEvent, PolicySubscriber } from './realtime-data.types';

/**
 * Row-level security reaches the stream.
 *
 * A table without RLS is delivered to every subscriber, as it always was. A
 * table with RLS is re-selected under each subscriber group's role and claims,
 * and delivered only where the row comes back. The filter never widens.
 */
interface FakeDb {
  meta: { rls: boolean; pk: string[]; cols?: string[] } | null | Error;
  /** Decide visibility from the claims JSON the check set and the pk values asked for. */
  visible: (claimsJson: string, role: string, pkValues: unknown[][]) => unknown[][];
  roleError?: Error;
  /** SELECT policies per role for the DELETE check (pg_policy lookup). */
  policies?: Record<string, { canSelect: boolean; list: Array<{ permissive: boolean; qual: string }> }>;
  /** Decide which deleted rows (1-based ordinals) the policies admit. */
  deletedVisible?: (claimsJson: string, role: string, rows: Record<string, unknown>[], sql: string) => number[];
}

function fakePool(db: FakeDb) {
  const state = { claims: '{}', role: '' };
  const client = {
    query: jest.fn(async (sql: string, params?: unknown[]) => {
      if (/SET LOCAL ROLE/.test(sql)) {
        if (db.roleError) throw db.roleError;
        state.role = sql.match(/"(\w+)"/)![1];
        return { rows: [] };
      }
      if (/request\.jwt\.claims/.test(sql)) {
        state.claims = params![0] as string;
        return { rows: [] };
      }
      if (/__bf_ord AS ord/.test(sql)) {
        const rows = JSON.parse(params![0] as string);
        const hit = db.deletedVisible ? db.deletedVisible(state.claims, state.role, rows, sql) : [];
        return { rows: hit.map((ord) => ({ ord: String(ord) })) };
      }
      if (/^SELECT .* FROM "/.test(sql)) {
        const placeholders = (sql.match(/\$\d+/g) ?? []).length;
        const pkCount = (sql.match(/ AS c\d+/g) ?? []).length;
        const tuples: unknown[][] = [];
        for (let i = 0; i < placeholders; i += pkCount) tuples.push(params!.slice(i, i + pkCount));
        const vis = db.visible(state.claims, state.role, tuples);
        return { rows: vis.map((t) => Object.fromEntries(t.map((v, i) => [`c${i}`, String(v)]))) };
      }
      return { rows: [] };
    }),
    release: jest.fn(),
  };
  const pool = {
    query: jest.fn(async (sql: string, params?: unknown[]) => {
      if (/pg_policy/.test(sql)) {
        const p = db.policies?.[params![2] as string];
        return { rows: [{ can_select: p?.canSelect ?? false, policies: p?.list ?? [] }] };
      }
      if (db.meta instanceof Error) throw db.meta;
      return { rows: db.meta ? [db.meta] : [] };
    }),
    connect: jest.fn(async () => client),
    on: jest.fn(),
    end: jest.fn().mockResolvedValue(undefined),
  };
  return { pool, client };
}

const prisma = {
  project: {
    findFirst: jest.fn().mockResolvedValue({ dbHost: 'h', dbPort: 5432, dbUser: 'u', dbPassword: 'p', dbName: 'd' }),
  },
} as any;

const built: RealtimePolicyService[] = [];

function build(db: FakeDb, env: Record<string, string> = {}) {
  const fake = fakePool(db);
  pg.pool = fake.pool;
  const svc = new RealtimePolicyService(prisma, { get: (k: string) => env[k] } as any);
  built.push(svc);
  return { svc, ...fake };
}

afterEach(() => {
  for (const svc of built.splice(0)) svc.onModuleDestroy();
});

const insert = (over: Partial<DataChangeEvent> = {}): DataChangeEvent => ({
  eventId: 'e1',
  type: 'INSERT',
  kind: 'table',
  entity: 'orders',
  new: { id: 7, owner: 'u1', total: 10 },
  old: null,
  commitTimestamp: 't',
  ...over,
});

const sub = (id: string, role: PolicySubscriber['role'], claims?: Record<string, unknown>): PolicySubscriber => ({
  id,
  role,
  jwtClaims: claims,
  policyGroup: policyGroupOf(role, claims),
});

const ids = (subs: PolicySubscriber[]) => subs.map((s) => s.id).sort();

describe('policyGroupOf', () => {
  it('ignores per-token noise so two tabs of one user share a group', () => {
    const a = policyGroupOf('authenticated', { sub: 'u1', exp: 1, iat: 2, jti: 'x', sid: 's1' });
    const b = policyGroupOf('authenticated', { sub: 'u1', exp: 9, iat: 8, jti: 'y', sid: 's2' });
    expect(a).toBe(b);
  });
  it('separates users, roles and the service key', () => {
    expect(policyGroupOf('authenticated', { sub: 'u1' })).not.toBe(policyGroupOf('authenticated', { sub: 'u2' }));
    expect(policyGroupOf('anon')).not.toBe(policyGroupOf('authenticated', {}));
    expect(policyGroupOf('service_role', { sub: 'x' })).toBe('service');
  });
});

describe('RealtimePolicyService.filterByPolicy', () => {
  afterEach(() => jest.restoreAllMocks());

  it('a table without RLS is delivered to everyone after one catalogue read and no role switch', async () => {
    const { svc, pool, client } = build({ meta: { rls: false, pk: ['id'] }, visible: () => [] }, { REALTIME_RLS_FILTER: 'all' });
    const subs = [sub('a', 'anon'), sub('u', 'authenticated', { sub: 'u1' }), sub('s', 'service_role')];
    const event = insert();
    const r = await svc.filterByPolicy('p1', event, subs);
    expect(ids(r.deliverTo)).toEqual(['a', 's', 'u']);
    expect(r.event).toBe(event);
    expect(pool.query).toHaveBeenCalledTimes(1);
    expect(pool.query.mock.calls[0][1]).toEqual(['public', 'orders']);
    expect(client.query).not.toHaveBeenCalled();
  });

  it('caches the catalogue facts for the TTL and refetches after it', async () => {
    const { svc, pool } = build({ meta: { rls: false, pk: ['id'] }, visible: () => [] }, { REALTIME_RLS_FILTER: 'all' });
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_000);
    await svc.filterByPolicy('p1', insert(), [sub('a', 'anon')]);
    await svc.filterByPolicy('p1', insert(), [sub('a', 'anon')]);
    expect(pool.query).toHaveBeenCalledTimes(1);
    now.mockReturnValue(1_000 + 60_001);
    await svc.filterByPolicy('p1', insert(), [sub('a', 'anon')]);
    expect(pool.query).toHaveBeenCalledTimes(2);
  });

  it('on an RLS table, re-selects once per (role, claims) group and delivers only where the row is visible', async () => {
    const { svc, client } = build(
      {
        meta: { rls: true, pk: ['id'] },
        visible: (claims, role, tuples) => (role === 'authenticated' && claims.includes('"u1"') ? tuples : []),
      },
      { REALTIME_RLS_FILTER: 'all' },
    );
    const subs = [
      sub('anon', 'anon'),
      sub('u1a', 'authenticated', { sub: 'u1', exp: 1 }),
      sub('u1b', 'authenticated', { sub: 'u1', exp: 2 }),
      sub('u2', 'authenticated', { sub: 'u2' }),
      sub('svc', 'service_role'),
    ];
    const r = await svc.filterByPolicy('p1', insert(), subs);
    expect(ids(r.deliverTo)).toEqual(['svc', 'u1a', 'u1b']);
    const roleSwitches = client.query.mock.calls.filter(([sql]) => /SET LOCAL ROLE/.test(sql)).map(([sql]) => sql);
    expect(roleSwitches.sort()).toEqual([
      'SET LOCAL ROLE "anon"',
      'SET LOCAL ROLE "authenticated"',
      'SET LOCAL ROLE "authenticated"',
    ]);
    const claimsSet = client.query.mock.calls.filter(([sql]) => /request\.jwt\.claims/.test(sql)).map(([, p]) => p![0]);
    expect(claimsSet).toEqual(expect.arrayContaining(['{}', JSON.stringify({ sub: 'u1', exp: 1 }), JSON.stringify({ sub: 'u2' })]));
    // every check is rolled back, never committed
    expect(client.query.mock.calls.some(([sql]) => sql === 'COMMIT')).toBe(false);
    expect(client.query.mock.calls.filter(([sql]) => sql === 'ROLLBACK')).toHaveLength(3);
  });

  it('an UPDATE carrying the whole previous row gives policy-checked subscribers only its key (security tick 2026-12-16)', async () => {
    const { svc } = build({
      meta: { rls: true, pk: ['id'] },
      visible: (claims, role, tuples) => (role === 'authenticated' && claims.includes('"u1"') ? tuples : []),
    });
    const ev = insert({ type: 'UPDATE', new: { id: 7, owner: 'u1', body: 'published' }, old: { id: 7, owner: 'u9', body: 'draft secret' } });
    const u1 = sub('u1', 'authenticated', { sub: 'u1' });
    const svcSub = sub('svc', 'service_role');
    const r = await svc.filterByPolicy('p1', ev, [u1, sub('u2', 'authenticated', { sub: 'u2' }), svcSub]);
    expect(ids(r.deliverTo)).toEqual(['svc', 'u1']);
    expect(r.event.old).toEqual({ id: 7, owner: 'u9', body: 'draft secret' });
    expect(r.checkedEvent?.old).toEqual({ id: 7 });
    expect(r.checkedEvent?.new).toEqual(ev.new);
    expect(r.checked?.has(u1)).toBe(true);
    expect(r.checked?.has(svcSub)).toBe(false);
  });

  it('an UPDATE whose old is already the key is delivered as is', async () => {
    const { svc } = build({ meta: { rls: true, pk: ['id'] }, visible: (_c, _r, t) => t });
    const r = await svc.filterByPolicy('p1', insert({ type: 'UPDATE', old: { id: 7 } }), [sub('u1', 'authenticated', { sub: 'u1' })]);
    expect(r.checkedEvent).toBeUndefined();
    expect(r.event.old).toEqual({ id: 7 });
  });

  it('by default (all mode) public-key subscribers are checked too', async () => {
    const { svc, client } = build({ meta: { rls: true, pk: ['id'] }, visible: () => [] });
    expect(svc.getMode()).toBe('all');
    const r = await svc.filterByPolicy('p1', insert(), [sub('a', 'anon'), sub('u', 'authenticated', { sub: 'u1' })]);
    expect(ids(r.deliverTo)).toEqual([]);
    const roles = client.query.mock.calls.filter(([sql]) => /SET LOCAL ROLE/.test(sql));
    expect(roles.map(([sql]) => sql)).toEqual(expect.arrayContaining(['SET LOCAL ROLE "authenticated"']));
    expect(roles).toHaveLength(2);
  });

  it('in jwt mode anon subscribers are not checked; signed-in ones are', async () => {
    const { svc, client } = build({ meta: { rls: true, pk: ['id'] }, visible: () => [] }, { REALTIME_RLS_FILTER: 'jwt' });
    expect(svc.getMode()).toBe('jwt');
    const r = await svc.filterByPolicy('p1', insert(), [sub('a', 'anon'), sub('u', 'authenticated', { sub: 'u1' })]);
    expect(ids(r.deliverTo)).toEqual(['a']);
    const roles = client.query.mock.calls.filter(([sql]) => /SET LOCAL ROLE/.test(sql));
    expect(roles).toHaveLength(1);
    expect(roles[0][0]).toBe('SET LOCAL ROLE "authenticated"');
  });

  it('in jwt mode with only anon subscribers no policy check runs (only the cached catalogue read for grants)', async () => {
    const { svc, pool, client } = build({ meta: { rls: true, pk: ['id'] }, visible: () => [] }, { REALTIME_RLS_FILTER: 'jwt' });
    const r = await svc.filterByPolicy('p1', insert(), [sub('a', 'anon'), sub('b', 'anon')]);
    expect(ids(r.deliverTo)).toEqual(['a', 'b']);
    expect(pool.query).toHaveBeenCalledTimes(1);
    expect(client.query).not.toHaveBeenCalled();
  });

  it('in jwt mode with only anon subscribers and the grant filter off nothing is read at all', async () => {
    const { svc, pool } = build(
      { meta: { rls: true, pk: ['id'] }, visible: () => [] },
      { REALTIME_RLS_FILTER: 'jwt', REALTIME_GRANT_FILTER: 'off' },
    );
    const r = await svc.filterByPolicy('p1', insert(), [sub('a', 'anon'), sub('b', 'anon')]);
    expect(ids(r.deliverTo)).toEqual(['a', 'b']);
    expect(pool.query).not.toHaveBeenCalled();
  });

  it('REALTIME_RLS_FILTER=off with REALTIME_GRANT_FILTER=off checks nobody', async () => {
    const { svc, pool } = build(
      { meta: { rls: true, pk: ['id'] }, visible: () => [] },
      { REALTIME_RLS_FILTER: 'off', REALTIME_GRANT_FILTER: 'off' },
    );
    expect(svc.isGrantFilterOn()).toBe(false);
    const r = await svc.filterByPolicy('p1', insert(), [sub('u', 'authenticated', { sub: 'u1' })]);
    expect(ids(r.deliverTo)).toEqual(['u']);
    expect(pool.query).not.toHaveBeenCalled();
  });

  it('a failing role switch withholds the event from that group only, and says what to run', async () => {
    const roleError: any = new Error('permission denied to set role');
    roleError.code = '42501';
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { svc } = build({ meta: { rls: true, pk: ['id'] }, visible: () => [], roleError }, { REALTIME_RLS_FILTER: 'all' });
    const r = await svc.filterByPolicy('p1', insert(), [sub('u', 'authenticated', { sub: 'u1' }), sub('s', 'service_role')]);
    expect(ids(r.deliverTo)).toEqual(['s']);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('ensure-rls-bootstrap'));
  });

  it('an RLS table without a primary key reaches service subscribers only, with one warning', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { svc, client } = build({ meta: { rls: true, pk: [] }, visible: () => [] }, { REALTIME_RLS_FILTER: 'all' });
    const subs = [sub('a', 'anon'), sub('s', 'service_role')];
    const r1 = await svc.filterByPolicy('p1', insert(), subs);
    const r2 = await svc.filterByPolicy('p1', insert(), subs);
    expect(ids(r1.deliverTo)).toEqual(['s']);
    expect(ids(r2.deliverTo)).toEqual(['s']);
    expect(client.query).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toMatch(/no primary key/);
  });

  describe('DELETE on an RLS table (#429, #430)', () => {
    const del = insert({ type: 'DELETE', new: null, old: { id: 7, owner: 'u1', total: 10 } });
    const ownerOnly = (claimsJson: string, _role: string, rows: Record<string, unknown>[]) => {
      const me = JSON.parse(claimsJson).sub;
      return rows.map((r, i) => (r.owner === me ? i + 1 : 0)).filter(Boolean);
    };
    const policies = {
      authenticated: { canSelect: true, list: [{ permissive: true, qual: '(owner = auth.uid())' }] },
      anon: { canSelect: true, list: [] },
    };

    it('a key-only DELETE from the database log reaches only the subscribers that need no check', async () => {
      const { svc, client } = build(
        { meta: { rls: true, pk: ['id'] }, visible: () => [], policies, deletedVisible: ownerOnly },
        { REALTIME_RLS_FILTER: 'all' },
      );
      const subs = [sub('a', 'anon'), sub('owner', 'authenticated', { sub: 'u1' }), sub('s', 'service_role')];
      const r = await svc.filterByPolicy('p1', { ...del, old: { id: 7 }, oldKeyOnly: true }, subs);
      expect(ids(r.deliverTo)).toEqual(['s']);
      expect(client.query.mock.calls.some(([sql]) => /__bf_ord/.test(sql))).toBe(false);
    });

    it('a DELETE whose old row lacks columns (SQL RETURNING id) is never judged on NULLs: service subscribers only', async () => {
      // A policy such as `hidden IS NOT TRUE` passes on a NULL that the real row would not have.
      const { svc, client, pool } = build(
        { meta: { rls: true, pk: ['id'], cols: ['id', 'owner', 'total'] }, visible: () => [], policies, deletedVisible: () => [1] },
        { REALTIME_RLS_FILTER: 'all' },
      );
      const subs = [sub('a', 'anon'), sub('owner', 'authenticated', { sub: 'u1' }), sub('s', 'service_role')];
      const r = await svc.filterByPolicy('p1', { ...del, old: { id: 7 } }, subs);
      expect(ids(r.deliverTo)).toEqual(['s']);
      expect(client.query.mock.calls.some(([sql]) => /__bf_ord/.test(sql))).toBe(false);
      // The column list was asked for, and asked again before withholding (a dropped column).
      expect(pool.query.mock.calls.filter(([sql]) => /AS cols/.test(sql)).length).toBeGreaterThanOrEqual(1);

      const marked = await svc.filterByPolicy('p1', { ...del, partial: ['total'] }, subs);
      expect(ids(marked.deliverTo)).toEqual(['s']);
    });

    it('a DELETE carrying every column of the table is checked as before', async () => {
      const { svc } = build(
        { meta: { rls: true, pk: ['id'], cols: ['id', 'owner', 'total'] }, visible: () => [], policies, deletedVisible: ownerOnly },
        { REALTIME_RLS_FILTER: 'all' },
      );
      const r = await svc.filterByPolicy('p1', del, [sub('owner', 'authenticated', { sub: 'u1' }), sub('x', 'authenticated', { sub: 'u2' })]);
      expect(ids(r.deliverTo)).toEqual(['owner']);
    });

    it('reaches only the subscribers whose policies admit the deleted row, with the whole row', async () => {
      const { svc, client } = build(
        { meta: { rls: true, pk: ['id'] }, visible: () => [], policies, deletedVisible: ownerOnly },
        { REALTIME_RLS_FILTER: 'all' },
      );
      const subs = [
        sub('a', 'anon'),
        sub('owner', 'authenticated', { sub: 'u1' }),
        sub('other', 'authenticated', { sub: 'u2' }),
        sub('s', 'service_role'),
      ];
      const r = await svc.filterByPolicy('p1', del, subs);
      expect(ids(r.deliverTo)).toEqual(['owner', 's']);
      expect(r.event.old).toEqual({ id: 7, owner: 'u1', total: 10 });
      const check = client.query.mock.calls.find(([sql]) => /__bf_ord/.test(sql))!;
      expect(check[0]).toContain('jsonb_populate_record(NULL::"public"."orders", o.doc)');
      expect(check[0]).toContain('WHERE (((owner = auth.uid())))');
      expect(client.query.mock.calls.some(([sql]) => sql === 'BEGIN READ ONLY')).toBe(true);
    });

    it('withholds from a role without SELECT privilege, and combines restrictive policies with AND', async () => {
      const seen: string[] = [];
      const { svc } = build(
        {
          meta: { rls: true, pk: ['id'] },
          visible: () => [],
          policies: {
            anon: { canSelect: false, list: [{ permissive: true, qual: 'true' }] },
            authenticated: {
              canSelect: true,
              list: [
                { permissive: true, qual: 'a' },
                { permissive: true, qual: 'b' },
                { permissive: false, qual: 'c' },
              ],
            },
          },
          deletedVisible: (_c, _r, rows, sql) => {
            seen.push(sql);
            return rows.map((_, i) => i + 1);
          },
        },
        { REALTIME_RLS_FILTER: 'all' },
      );
      const r = await svc.filterByPolicy('p1', del, [sub('a', 'anon'), sub('u', 'authenticated', { sub: 'u1' })]);
      expect(ids(r.deliverTo)).toEqual(['u']);
      expect(seen).toHaveLength(1);
      expect(seen[0]).toContain('WHERE ((a) OR (b)) AND (c)');
    });

    it('a failed check withholds the event from that group only', async () => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const { svc } = build(
        {
          meta: { rls: true, pk: ['id'] },
          visible: () => [],
          policies,
          deletedVisible: () => {
            throw new Error('column "owner" does not exist');
          },
        },
        { REALTIME_RLS_FILTER: 'all' },
      );
      const r = await svc.filterByPolicy('p1', del, [sub('u', 'authenticated', { sub: 'u1' }), sub('s', 'service_role')]);
      expect(ids(r.deliverTo)).toEqual(['s']);
    });

    it('batches the deleted rows of one group into one check', async () => {
      const { svc, client } = build(
        { meta: { rls: true, pk: ['id'] }, visible: () => [], policies, deletedVisible: ownerOnly },
        { REALTIME_RLS_FILTER: 'all' },
      );
      const subs = [sub('owner', 'authenticated', { sub: 'u1' })];
      const rows = [{ id: 1, owner: 'u1' }, { id: 2, owner: 'u9' }, { id: 3, owner: 'u1' }];
      const results = await Promise.all(
        rows.map((row) => svc.filterByPolicy('p1', insert({ type: 'DELETE', new: null, old: row }), subs)),
      );
      expect(results.map((r) => r.deliverTo.length)).toEqual([1, 0, 1]);
      expect(client.query.mock.calls.filter(([sql]) => /__bf_ord/.test(sql))).toHaveLength(1);
    });
  });

  it('REALTIME_RLS_DELETE=pk keeps the former behaviour: primary key only, to everyone; without RLS the row is untouched', async () => {
    const del = insert({ type: 'DELETE', new: null, old: { id: 7, owner: 'u1', total: 10 } });
    const rls = build({ meta: { rls: true, pk: ['id'] }, visible: () => [] }, { REALTIME_RLS_FILTER: 'all', REALTIME_RLS_DELETE: 'pk' });
    const r = await rls.svc.filterByPolicy('p1', del, [sub('a', 'anon'), sub('u', 'authenticated', { sub: 'u2' })]);
    expect(ids(r.deliverTo)).toEqual(['a', 'u']);
    expect(r.event.old).toEqual({ id: 7 });
    expect(rls.client.query).not.toHaveBeenCalled();

    const plain = build({ meta: { rls: false, pk: ['id'] }, visible: () => [] }, { REALTIME_RLS_FILTER: 'all' });
    const r2 = await plain.svc.filterByPolicy('p1', del, [sub('a', 'anon')]);
    expect(r2.event.old).toEqual({ id: 7, owner: 'u1', total: 10 });
  });

  it('looks a collection up in the nosql schema', async () => {
    const { svc, pool } = build({ meta: { rls: false, pk: ['id'] }, visible: () => [] }, { REALTIME_RLS_FILTER: 'all' });
    await svc.filterByPolicy('p1', insert({ kind: 'collection', entity: 'posts' }), [sub('a', 'anon')]);
    expect(pool.query.mock.calls[0][1]).toEqual(['nosql', 'posts']);
  });

  it('batches concurrent checks of one group into a single select and resolves each event on its own', async () => {
    const { svc, client } = build(
      { meta: { rls: true, pk: ['id'] }, visible: (_c, _r, tuples) => tuples.filter((t) => Number(t[0]) % 2 === 1) },
      { REALTIME_RLS_FILTER: 'all' },
    );
    const subs = [sub('u', 'authenticated', { sub: 'u1' })];
    const results = await Promise.all([1, 2, 3].map((id) => svc.filterByPolicy('p1', insert({ eventId: `e${id}`, new: { id } }), subs)));
    expect(results.map((r) => r.deliverTo.length)).toEqual([1, 0, 1]);
    const selects = client.query.mock.calls.filter(([sql]) => /^SELECT .* FROM "public"\."orders"/.test(sql));
    expect(selects).toHaveLength(1);
    expect(selects[0][0]).toContain('IN ($1, $2, $3)');
    expect(selects[0][1]).toEqual([1, 2, 3]);
    expect(client.query.mock.calls.filter(([sql]) => /SET LOCAL ROLE/.test(sql))).toHaveLength(1);
  });

  it('a composite primary key is matched as a row value', async () => {
    const { svc, client } = build(
      { meta: { rls: true, pk: ['tenant', 'id'] }, visible: (_c, _r, tuples) => tuples },
      { REALTIME_RLS_FILTER: 'all' },
    );
    const r = await svc.filterByPolicy('p1', insert({ new: { tenant: 't1', id: 5 } }), [sub('u', 'authenticated', { sub: 'u1' })]);
    expect(r.deliverTo).toHaveLength(1);
    const select = client.query.mock.calls.find(([sql]) => /^SELECT .* FROM "public"/.test(sql))!;
    expect(select[0]).toContain('WHERE ("tenant", "id") IN (($1, $2))');
    expect(select[1]).toEqual(['t1', 5]);
  });

  it('when the catalogue cannot be read and nothing is cached, only unchecked subscribers receive the event', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { svc } = build({ meta: new Error('connection refused'), visible: () => [] }, { REALTIME_RLS_FILTER: 'all' });
    const r = await svc.filterByPolicy('p1', insert(), [sub('a', 'anon'), sub('s', 'service_role')]);
    expect(ids(r.deliverTo)).toEqual(['s']);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('could not read catalogue facts'));
  });

  it('a stale cached answer is used when a refresh fails', async () => {
    const db: FakeDb = { meta: { rls: false, pk: ['id'] }, visible: () => [] };
    const { svc } = build(db, { REALTIME_RLS_FILTER: 'all' });
    const now = jest.spyOn(Date, 'now').mockReturnValue(5_000);
    await svc.filterByPolicy('p1', insert(), [sub('a', 'anon')]);
    db.meta = new Error('timeout');
    now.mockReturnValue(5_000 + 120_000);
    const r = await svc.filterByPolicy('p1', insert(), [sub('a', 'anon')]);
    expect(ids(r.deliverTo)).toEqual(['a']);
  });
});

describe('RealtimePolicyService table and column grants (SEC-1218-31)', () => {
  afterEach(() => jest.restoreAllMocks());
  const noRls = (grants: Record<string, { table: boolean; cols?: string[] | null }>) => ({ rls: false, pk: ['id'], grants }) as any;
  const update = (): DataChangeEvent =>
    insert({ type: 'UPDATE', new: { id: 7, owner: 'u1', total: 10 }, old: { id: 7, owner: 'u1', total: 9 }, partial: ['total'] });

  it('withholds a table without SELECT from anon and authenticated, never from the service role', async () => {
    const { svc } = build({ meta: noRls({ anon: { table: false, cols: [] }, authenticated: { table: false, cols: [] } }), visible: () => [] });
    const subs = [sub('a', 'anon'), sub('u', 'authenticated', { sub: 'u1' }), sub('s', 'service_role')];
    const r = await svc.filterByPolicy('p1', insert(), subs);
    expect(ids(r.deliverTo)).toEqual(['s']);
  });

  it('checks each role on its own grant', async () => {
    const { svc } = build({ meta: noRls({ anon: { table: false, cols: [] }, authenticated: { table: true } }), visible: () => [] });
    const r = await svc.filterByPolicy('p1', insert(), [sub('a', 'anon'), sub('u', 'authenticated', { sub: 'u1' })]);
    expect(ids(r.deliverTo)).toEqual(['u']);
    expect(r.perSubscriber).toBeUndefined();
  });

  it('a role granted some columns receives only those columns, in new, old and partial', async () => {
    const { svc } = build({ meta: noRls({ anon: { table: false, cols: ['id', 'owner'] }, authenticated: { table: true } }), visible: () => [] });
    const a = sub('a', 'anon');
    const u = sub('u', 'authenticated', { sub: 'u1' });
    const event = update();
    const r = await svc.filterByPolicy('p1', event, [a, u]);
    expect(ids(r.deliverTo)).toEqual(['a', 'u']);
    const forAnon = r.perSubscriber!.get(a)!;
    expect(forAnon.new).toEqual({ id: 7, owner: 'u1' });
    expect(forAnon.old).toEqual({ id: 7, owner: 'u1' });
    expect(forAnon.partial).toBeUndefined();
    expect(r.perSubscriber!.has(u)).toBe(false);
    expect(r.event).toBe(event);
  });

  it('a row filter on a column the role cannot read withholds the event', async () => {
    const { svc } = build({ meta: noRls({ anon: { table: false, cols: ['id'] } }), visible: () => [] });
    const a = { ...sub('a', 'anon'), filters: [{ column: 'total' }] };
    const b = { ...sub('b', 'anon'), filters: [{ column: 'id' }] };
    const r = await svc.filterByPolicy('p1', insert(), [a, b]);
    expect(ids(r.deliverTo)).toEqual(['b']);
  });

  it('a role that does not exist in the database is delivered to as before', async () => {
    const { svc } = build({ meta: noRls({}), visible: () => [] });
    const r = await svc.filterByPolicy('p1', insert(), [sub('a', 'anon')]);
    expect(ids(r.deliverTo)).toEqual(['a']);
  });

  it('applies on a table with row-level security after the policy check', async () => {
    const { svc } = build({
      meta: { rls: true, pk: ['id'], grants: { authenticated: { table: false, cols: ['id', 'total'] } } } as any,
      visible: (_c, _r, tuples) => tuples,
    });
    const u = sub('u', 'authenticated', { sub: 'u1' });
    const r = await svc.filterByPolicy('p1', insert(), [u]);
    expect(ids(r.deliverTo)).toEqual(['u']);
    expect(r.perSubscriber!.get(u)!.new).toEqual({ id: 7, total: 10 });
  });

  it('withholds from anon and authenticated when the catalogue cannot be read', async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { svc } = build({ meta: new Error('down'), visible: () => [] }, { REALTIME_RLS_FILTER: 'jwt' });
    const r = await svc.filterByPolicy('p1', insert(), [sub('a', 'anon'), sub('s', 'service_role')]);
    expect(ids(r.deliverTo)).toEqual(['s']);
  });

  it('REALTIME_GRANT_FILTER=off restores the former delivery', async () => {
    const { svc } = build(
      { meta: noRls({ anon: { table: false, cols: [] } }), visible: () => [] },
      { REALTIME_GRANT_FILTER: 'off' },
    );
    const r = await svc.filterByPolicy('p1', insert(), [sub('a', 'anon')]);
    expect(ids(r.deliverTo)).toEqual(['a']);
  });

  it('asks the catalogue for the grants of the API roles', async () => {
    const { svc, pool } = build({ meta: noRls({}), visible: () => [] });
    await svc.filterByPolicy('p1', insert(), [sub('a', 'anon')]);
    const sql = pool.query.mock.calls[0][0] as string;
    expect(sql).toMatch(/has_table_privilege\(r\.oid, c\.oid, 'SELECT'\)/);
    expect(sql).toMatch(/has_column_privilege\(r\.oid, c\.oid, a\.attnum, 'SELECT'\)/);
    expect(sql).toMatch(/rolname IN \('anon', 'authenticated'\)/);
  });
});

describe('keepColumns / columnAccessOf', () => {
  it('returns the same event when nothing is removed', () => {
    const e = insert();
    expect(keepColumns(e, ['id', 'owner', 'total'])).toBe(e);
  });
  it('reads a missing role as unrestricted and an empty column list as none', () => {
    expect(columnAccessOf({ rls: false, pk: [] }, 'anon')).toBe('all');
    expect(columnAccessOf({ rls: false, pk: [], grants: { anon: { table: false, cols: [] } } }, 'anon')).toBe('none');
    expect(columnAccessOf({ rls: false, pk: [], grants: { anon: { table: false, cols: ['id'] } } }, 'anon')).toEqual(['id']);
  });
});
