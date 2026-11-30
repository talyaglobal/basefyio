import { readSlowQueries } from './slow-queries.service';

function client(answers: Record<string, any[] | Error>) {
  const calls: string[] = [];
  return {
    calls,
    query: jest.fn(async (sql: string) => {
      calls.push(sql);
      for (const [fragment, rows] of Object.entries(answers)) {
        if (sql.includes(fragment)) {
          if (rows instanceof Error) throw rows;
          return { rows };
        }
      }
      return { rows: [] };
    }),
  };
}

describe('readSlowQueries', () => {
  it('says so when the server does not preload pg_stat_statements', async () => {
    const c = client({ shared_preload_libraries: [{ libs: 'pg_cron' }] });
    const r = await readSlowQueries(c as any);
    expect(r).toMatchObject({ available: false, reason: 'not_preloaded' });
    expect(c.calls.at(-1)).toBe('ROLLBACK');
  });

  it('offers the enable statement when the extension is not created in the project', async () => {
    const c = client({ shared_preload_libraries: [{ libs: 'pg_stat_statements' }] });
    const r = await readSlowQueries(c as any);
    expect(r).toMatchObject({ available: false, reason: 'not_installed' });
    expect((r as any).hint).toContain('CREATE EXTENSION IF NOT EXISTS pg_stat_statements');
  });

  it('returns the slowest statements of this database, as numbers, read-only', async () => {
    const c = client({
      shared_preload_libraries: [{ libs: 'pg_stat_statements, auto_explain' }],
      'FROM pg_extension': [{ '?column?': 1 }],
      'FROM pg_stat_statements': [
        { query_id: '42', query: 'select * from t', calls: '3', total_ms: '90.5', mean_ms: '30.1', max_ms: '60', rows: '12' },
      ],
    });
    const r = await readSlowQueries(c as any);
    expect(r).toMatchObject({
      available: true,
      queries: [{ queryId: '42', query: 'select * from t', calls: 3, totalMs: 90.5, meanMs: 30.1, maxMs: 60, rows: 12 }],
    });
    expect(c.calls[0]).toBe('BEGIN READ ONLY');
    const sel = c.calls.find((s) => s.includes('FROM pg_stat_statements'))!;
    expect(sel).toContain('current_database()');
    expect(c.calls.at(-1)).toBe('ROLLBACK');
  });
});
