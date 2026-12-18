jest.mock('./projects.service', () => ({ ProjectsService: class {} }));
jest.mock('../realtime-data/realtime-data.service', () => ({ RealtimeDataService: class {} }));

import { PublicApiService } from './public-api.service';
import { fixtureSchema } from './postgrest/test-fixtures';

/** An upsert's ON CONFLICT tail names only real, sanitized columns of the table. */
function harness() {
  const statements: string[] = [];
  const client = {
    query: jest.fn(async (sql: string) => {
      statements.push(sql);
      return { rows: [{}], rowCount: 1 };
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

describe('PublicApiService.insert with a conflict resolution', () => {
  it('writes back the sent columns of a normal upsert', async () => {
    const { svc, statements } = harness();
    await svc.insert('p1', 'users', [{ id: 1, name: 'Ada' }], false, ctx, {}, 'merge-duplicates');
    const insert = statements.find((s) => s.startsWith('INSERT'))!;
    expect(insert).toContain('ON CONFLICT ("id") DO UPDATE SET "id" = EXCLUDED."id", "name" = EXCLUDED."name"');
  });

  it('refuses a body key that is not a plain column name, before any SQL runs', async () => {
    const { svc, statements } = harness();
    await expect(
      svc.insert('p1', 'users', [{ id: 1, 'name" = 1, "email': 'x' }], false, ctx, {}, 'merge-duplicates'),
    ).rejects.toThrow();
    expect(statements.some((s) => s.startsWith('INSERT'))).toBe(false);
  });

  it('refuses a key that is not a column of the table', async () => {
    const { svc, statements } = harness();
    await expect(
      svc.insert('p1', 'users', [{ id: 1, nickname: 'x' }], false, ctx, {}, 'ignore-duplicates'),
    ).rejects.toThrow(/nickname/);
    expect(statements.some((s) => s.startsWith('INSERT'))).toBe(false);
  });
});
