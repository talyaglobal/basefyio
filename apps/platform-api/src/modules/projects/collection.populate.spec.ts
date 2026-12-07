import { CollectionService } from './collection.service';

/** Sheet to App "Import the rows too" (#323): rows reach the generated tables. */
describe('CollectionService.populateGeneratedTables', () => {
  function build() {
    const queries: Array<{ sql: string; params?: unknown[] }> = [];
    const client = {
      query: jest.fn(async (sql: string, params?: unknown[]) => {
        queries.push({ sql, params });
        return { rows: [], rowCount: 0 };
      }),
      release: jest.fn(),
    };
    const pool = { connect: jest.fn(async () => client), end: jest.fn(async () => undefined) };
    const svc = new CollectionService({} as any, {} as any, {} as any);
    jest.spyOn(svc as any, 'getProjectPool').mockResolvedValue({ pool });
    return { svc, queries };
  }

  it('binds every value as a $n parameter', async () => {
    const { svc, queries } = build();
    const res = await svc.populateGeneratedTables(
      'p1',
      [{ name: 'checks', columns: ['category', 'question'], rows: [['Auth', 'Has 2FA?'], ['Data', 'Backups?']] }],
      [],
      'u1',
    );
    const insert = queries.find((q) => q.sql.startsWith('INSERT'))!;
    expect(insert.sql).toBe('INSERT INTO "public"."checks" ("category", "question") VALUES ($1, $2), ($3, $4)');
    expect(insert.params).toEqual(['Auth', 'Has 2FA?', 'Data', 'Backups?']);
    expect(res.inserted).toEqual({ checks: 2 });
    expect(res.notes).toEqual([]);
  });

  it('says so when no sheet column matches the table', async () => {
    const { svc, queries } = build();
    const res = await svc.populateGeneratedTables('p1', [{ name: 'checks', columns: [], rows: [[], []] }], [], 'u1');
    expect(queries.some((q) => q.sql.startsWith('INSERT'))).toBe(false);
    expect(res.notes[0]).toMatch(/none of the sheet's columns match/);
  });
});
