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

  it('a malformed document id is a 404 without touching the database', async () => {
    const { svc } = reader({ count: 0, rls: true, hasPolicy: true });
    await expect(svc.findDocumentById('p1', 'orders', 'not-a-uuid', { role: 'anon' } as any)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect((svc as any).getPool).not.toHaveBeenCalled();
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
