import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import {
  PublicCollectionApiService,
  assertDocumentBodies,
  mapCollectionError,
} from './public-collection-api.service';

/**
 * #317 / #349: on a fresh document project the anon POST answered 500 and the
 * anon GET answered an empty list although documents existed. A collection is
 * created with row-level security on and only a service_role policy, so the
 * anon INSERT is refused with 42501; that refusal was read as "the RLS roles
 * are missing", ran the role auto-heal and surfaced as a 500.
 */

type Handler = (sql: string, params?: unknown[]) => any;

function build(handler: Handler) {
  const client = {
    query: jest.fn(async (sql: string, params?: unknown[]) => {
      if (/^(BEGIN|COMMIT|ROLLBACK)/.test(sql) || sql.startsWith('SELECT set_config')) return { rows: [] };
      if (sql.startsWith('SET LOCAL ROLE')) return { rows: [] };
      return handler(sql, params);
    }),
    release: jest.fn(),
  };
  const projectsService = { ensureRlsBootstrap: jest.fn().mockResolvedValue({ sentinelPassed: true }) };
  const svc = Object.create(PublicCollectionApiService.prototype) as any;
  Object.assign(svc, {
    logger: { warn: jest.fn(), log: jest.fn(), error: jest.fn() },
    poolCache: new Map(),
    autoHealLastAttemptMs: new Map(),
    projectsService,
  });
  svc.getPool = jest.fn().mockResolvedValue({ connect: jest.fn().mockResolvedValue(client) });
  return { svc: svc as PublicCollectionApiService, client, projectsService };
}

const rlsError = () =>
  Object.assign(new Error('new row violates row-level security policy for table "orders"'), { code: '42501' });

describe('PublicCollectionApiService writes under row-level security', () => {
  it('an anon insert the policy refuses is a 403 naming the fix, never a 500, and never runs the auto-heal', async () => {
    const { svc, projectsService } = build((sql) => {
      if (sql.startsWith('INSERT INTO')) throw rlsError();
      return { rows: [] };
    });
    const err = await svc
      .insertDocuments('p1', 'orders', { qty: 3, item: 'pen' }, false, { role: 'anon' } as any)
      .catch((e) => e);
    expect(err).toBeInstanceOf(ForbiddenException);
    expect(err.getResponse()).toMatchObject({ code: 'collection_rls_denied' });
    expect(err.message).toMatch(/Row-level security on collection "orders"/);
    expect(projectsService.ensureRlsBootstrap).not.toHaveBeenCalled();
  });

  it('a refused SET ROLE still runs the auto-heal once', async () => {
    let roleCalls = 0;
    const { svc, client, projectsService } = build((sql) => {
      if (sql.startsWith('INSERT INTO')) return { rows: [], rowCount: 1 };
      return { rows: [] };
    });
    client.query.mockImplementation(async (sql: string) => {
      if (sql.startsWith('SET LOCAL ROLE') && roleCalls++ === 0) {
        throw Object.assign(new Error('permission denied to set role "anon"'), { code: '42501' });
      }
      if (sql.startsWith('INSERT INTO')) return { rows: [], rowCount: 1 };
      return { rows: [] };
    });
    await expect(svc.insertDocuments('p1', 'orders', { a: 1 }, false, { role: 'anon' } as any)).resolves.toEqual({
      count: 1,
    });
    expect(projectsService.ensureRlsBootstrap).toHaveBeenCalledWith('p1');
  });

  it('accepts a single object and an array; refuses non-objects with 400', async () => {
    const { svc } = build((sql) => (sql.startsWith('INSERT INTO') ? { rows: [], rowCount: 2 } : { rows: [] }));
    await expect(svc.insertDocuments('p1', 'orders', [{ a: 1 }, { b: 2 }], false, { role: 'service_role' } as any)).resolves.toEqual({ count: 2 });
    for (const bad of [null, 'text', 42, [], [1, 2], [{ a: 1 }, 'x']]) {
      await expect(
        svc.insertDocuments('p1', 'orders', bad, false, { role: 'service_role' } as any),
      ).rejects.toBeInstanceOf(BadRequestException);
    }
  });

  it('a missing collection is a 404', async () => {
    const { svc } = build((sql) => {
      if (sql.startsWith('INSERT INTO')) throw Object.assign(new Error('relation does not exist'), { code: '42P01' });
      return { rows: [] };
    });
    await expect(
      svc.insertDocuments('p1', 'nope', { a: 1 }, false, { role: 'service_role' } as any),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('PublicCollectionApiService reads under row-level security', () => {
  const reader = (opts: { count: number; rls: boolean; hasPolicy: boolean }) =>
    build((sql) => {
      if (sql.startsWith('SELECT COUNT')) return { rows: [{ total: opts.count }] };
      if (sql.includes('pg_policies')) return { rows: [{ rls: opts.rls, has_policy: opts.hasPolicy }] };
      if (sql.startsWith('SELECT')) return { rows: opts.count ? [{ id: 'x', data: {} }] : [] };
      return { rows: [] };
    });

  it('no policy lets anon read: 403 instead of an empty list that looks like no data', async () => {
    const { svc } = reader({ count: 0, rls: true, hasPolicy: false });
    const err = await svc.findDocuments('p1', 'orders', {}, { role: 'anon' } as any).catch((e) => e);
    expect(err).toBeInstanceOf(ForbiddenException);
    expect(err.message).toMatch(/read documents/);
  });

  it('a policy that matches nothing still answers an empty list', async () => {
    const { svc } = reader({ count: 0, rls: true, hasPolicy: true });
    await expect(svc.findDocuments('p1', 'orders', {}, { role: 'anon' } as any)).resolves.toEqual({ data: [], count: 0 });
  });

  it('the service key reads every document and is never checked against policies', async () => {
    const { svc, client } = reader({ count: 0, rls: true, hasPolicy: false });
    await expect(svc.findDocuments('p1', 'orders', {}, { role: 'service_role' } as any)).resolves.toEqual({ data: [], count: 0 });
    expect(client.query.mock.calls.some((c: any[]) => String(c[0]).includes('pg_policies'))).toBe(false);
  });

  it('rows found: no extra policy query', async () => {
    const { svc, client } = reader({ count: 1, rls: true, hasPolicy: true });
    const res = await svc.findDocuments('p1', 'orders', {}, { role: 'anon' } as any);
    expect(res.count).toBe(1);
    expect(client.query.mock.calls.some((c: any[]) => String(c[0]).includes('pg_policies'))).toBe(false);
  });

  it('breaks ties of a sorted list, and does not make an unsorted one read the whole collection', async () => {
    const sql = async (options: any) => {
      const { svc, client } = reader({ count: 1, rls: true, hasPolicy: true });
      await svc.findDocuments('p1', 'orders', options, { role: 'anon' } as any);
      return client.query.mock.calls.map((c: any[]) => String(c[0])).find((q) => q.includes('LIMIT'));
    };
    expect(await sql({ sort: { created_at: -1 } })).toContain('ORDER BY "created_at" DESC NULLS LAST, created_at, id LIMIT');
    expect(await sql({})).not.toContain('ORDER BY');
  });

  it('a malformed document id is a 404 without touching the database', async () => {
    const { svc } = reader({ count: 0, rls: true, hasPolicy: true });
    await expect(svc.findDocumentById('p1', 'orders', 'not-a-uuid', { role: 'anon' } as any)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect((svc as any).getPool).not.toHaveBeenCalled();
  });
});

/**
 * #435: REST writes to a collection published nothing, so a `collection:<name>`
 * stream stayed silent although its binding was on. They now publish like the
 * dashboard's collection writes and the table REST API.
 */
describe('PublicCollectionApiService realtime events', () => {
  const ID = '0b9c3d4e-1f2a-4b5c-8d6e-7f8091a2b3c4';
  const withRealtime = (handler: Handler) => {
    const built = build(handler);
    const realtimeData = { publishChange: jest.fn() };
    const ownerPool = { query: jest.fn().mockResolvedValue({ rows: [{ id: ID, data: { a: 1 } }] }) };
    Object.assign(built.svc as any, { realtimeData });
    (built.svc as any).getPool = jest.fn().mockResolvedValue({
      connect: jest.fn().mockResolvedValue(built.client),
      query: ownerPool.query,
    });
    return { ...built, realtimeData, ownerPool };
  };
  const flush = () => new Promise((r) => setImmediate(r));

  it('an insert publishes each written document and answers their ids', async () => {
    const { svc, realtimeData } = withRealtime((sql) =>
      sql.startsWith('INSERT INTO') ? { rows: [{ id: ID, data: { a: 1 } }], rowCount: 1 } : { rows: [] },
    );
    await expect(svc.insertDocuments('p1', 'posts', { a: 1 }, false, { role: 'service_role' } as any)).resolves.toEqual({
      count: 1,
      ids: [ID],
    });
    await flush();
    expect(realtimeData.publishChange).toHaveBeenCalledWith('p1', {
      type: 'INSERT', kind: 'collection', entity: 'posts', new: { id: ID, data: { a: 1 } },
    });
  });

  it('a role that may insert but not read: the write still succeeds, ids are named, the row is read back for realtime', async () => {
    const { svc, client, realtimeData, ownerPool } = withRealtime((sql) => {
      if (sql.startsWith('INSERT INTO') && sql.includes('RETURNING')) {
        throw Object.assign(new Error('new row violates row-level security policy'), { code: '42501' });
      }
      if (sql.startsWith('INSERT INTO')) return { rows: [], rowCount: 1 };
      return { rows: [] };
    });
    const res: any = await svc.insertDocuments('p1', 'posts', { a: 1 }, false, { role: 'anon' } as any);
    expect(res.count).toBe(1);
    expect(res.ids).toHaveLength(1);
    const sqls = client.query.mock.calls.map((c: any[]) => String(c[0]));
    expect(sqls).toContain('ROLLBACK TO SAVEPOINT bf_rt');
    expect(sqls.some((s: string) => s.includes('(id, data) VALUES'))).toBe(true);
    await flush();
    expect(ownerPool.query.mock.calls[0][1]).toEqual([res.ids]);
    expect(realtimeData.publishChange).toHaveBeenCalledTimes(1);
  });

  it('return=representation keeps a RETURNING refusal as the answer (403)', async () => {
    const { svc, realtimeData } = withRealtime((sql) => {
      if (sql.startsWith('INSERT INTO')) throw Object.assign(new Error('rls'), { code: '42501' });
      return { rows: [] };
    });
    await expect(svc.insertDocuments('p1', 'posts', { a: 1 }, true, { role: 'anon' } as any)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await flush();
    expect(realtimeData.publishChange).not.toHaveBeenCalled();
  });

  it('update and delete publish with the row; delete carries the whole deleted document', async () => {
    const row = { id: ID, data: { a: 2 } };
    const { svc, realtimeData } = withRealtime((sql) =>
      /^(UPDATE|DELETE)/.test(sql.trim()) ? { rows: [row], rowCount: 1 } : { rows: [] },
    );
    await svc.updateDocument('p1', 'posts', ID, { a: 2 }, false, { role: 'service_role' } as any);
    await svc.deleteDocument('p1', 'posts', ID, false, { role: 'service_role' } as any);
    await flush();
    expect(realtimeData.publishChange.mock.calls.map((c: any[]) => c[1])).toEqual([
      { type: 'UPDATE', kind: 'collection', entity: 'posts', new: row, old: { id: ID } },
      { type: 'DELETE', kind: 'collection', entity: 'posts', old: row, new: null },
    ]);
  });

  it('a failed write publishes nothing', async () => {
    const { svc, realtimeData } = withRealtime((sql) => (/^UPDATE/.test(sql.trim()) ? { rows: [], rowCount: 0 } : { rows: [] }));
    await expect(svc.updateDocument('p1', 'posts', ID, { a: 2 }, false, { role: 'service_role' } as any)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await flush();
    expect(realtimeData.publishChange).not.toHaveBeenCalled();
  });
});

describe('collection helpers', () => {
  it('assertDocumentBodies', () => {
    expect(assertDocumentBodies({ a: 1 })).toEqual([{ a: 1 }]);
    expect(() => assertDocumentBodies(undefined)).toThrow(BadRequestException);
  });

  it('mapCollectionError passes HTTP errors through', () => {
    const e = new NotFoundException('x');
    expect(mapCollectionError(e, 'c', 'anon', 'read')).toBe(e);
  });
});
