jest.mock('./projects.service', () => ({ ProjectsService: class {} }));
jest.mock('../realtime-data/realtime-data.service', () => ({ RealtimeDataService: class {} }));

import { BadRequestException } from '@nestjs/common';
import { PublicApiService, defaultValuesInsert } from './public-api.service';
import { fixtureSchema } from './postgrest/test-fixtures';

/** #337: POST {} answered 400 "No columns provided"; it now inserts a row of column defaults. */
function harness() {
  const statements: Array<{ sql: string; params: unknown[] }> = [];
  const client = {
    query: jest.fn(async (sql: string, params: unknown[] = []) => {
      statements.push({ sql, params });
      const n = /generate_series\(1, (\d+)\)/.exec(sql)?.[1];
      const count = n ? Number(n) : 1;
      return { rows: Array.from({ length: count }, (_, i) => ({ id: i + 1 })), rowCount: count };
    }),
  };
  const svc = new PublicApiService({} as any, { get: () => undefined } as any, {} as any, { publishChange: jest.fn() } as any);
  clearInterval((svc as any).poolCleanupTimer);
  (svc as any).withRls = (_p: string, _c: unknown, fn: (c: unknown) => unknown) => fn(client);
  (svc as any).withSchemaRetry = (_p: string, run: (force: boolean) => unknown) => run(false);
  const fx = fixtureSchema();
  (svc as any).schemaCache = Object.assign(fx.cache, { get: async () => fx.schema });
  (svc as any).publishChange = jest.fn();
  return { svc, statements };
}

const ctx = { role: 'authenticated', schema: 'public' } as any;

describe('defaultValuesInsert', () => {
  it('one row is DEFAULT VALUES; several are a zero-column select', () => {
    expect(defaultValuesInsert('"public"."t"', 1)).toBe('INSERT INTO "public"."t" DEFAULT VALUES RETURNING *');
    expect(defaultValuesInsert('"public"."t"', 3)).toBe(
      'INSERT INTO "public"."t" SELECT FROM generate_series(1, 3) RETURNING *',
    );
  });
});

describe('PublicApiService.insert with no columns (#337)', () => {
  it('{} inserts one row of defaults and returns it', async () => {
    const { svc, statements } = harness();
    const rows: any = await svc.insert('p1', 'notes', {}, true, ctx);
    expect(statements.map((s) => s.sql)).toEqual([expect.stringMatching(/DEFAULT VALUES RETURNING \*$/)]);
    expect(statements[0].params).toEqual([]);
    expect(rows).toEqual([{ id: 1 }]);
  });

  it('[{}, {}] inserts two rows and counts them', async () => {
    const { svc } = harness();
    await expect(svc.insert('p1', 'notes', [{}, {}], false, ctx)).resolves.toEqual({ count: 2 });
  });

  it('a mix of empty and filled rows is still refused', async () => {
    const { svc } = harness();
    await expect(svc.insert('p1', 'notes', [{}, { title: 'x' }], false, ctx)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('an upsert with no columns is still refused', async () => {
    const { svc } = harness();
    await expect(svc.insert('p1', 'notes', {}, false, ctx, {}, 'merge-duplicates')).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});
