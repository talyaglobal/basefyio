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
  it('says so when the server did not load the library (SQLSTATE 55000 on the query), without reading shared_preload_libraries', async () => {
    const err = Object.assign(new Error('pg_stat_statements must be loaded via shared_preload_libraries'), { code: '55000' });
    const c = client({ 'FROM pg_extension': [{ '?column?': 1 }], 'FROM pg_stat_statements': err });
    const r = await readSlowQueries(c as any);
    expect(r).toMatchObject({ available: false, reason: 'not_preloaded' });
    expect(c.calls.some((s) => s.includes('shared_preload_libraries'))).toBe(false);
    expect(c.calls.at(-1)).toBe('ROLLBACK');
  });

  it('rethrows any other error from the query', async () => {
    const c = client({ 'FROM pg_extension': [{ '?column?': 1 }], 'FROM pg_stat_statements': Object.assign(new Error('boom'), { code: '42501' }) });
    await expect(readSlowQueries(c as any)).rejects.toThrow('boom');
    expect(c.calls.at(-1)).toBe('ROLLBACK');
  });

  it('offers the enable hint when the extension is not created in the project', async () => {
    const c = client({});
    const r = await readSlowQueries(c as any);
    expect(r).toMatchObject({ available: false, reason: 'not_installed' });
    expect((r as any).hint).toContain('CREATE EXTENSION IF NOT EXISTS pg_stat_statements');
  });

  it('returns the slowest statements of this database, as numbers, read-only', async () => {
    const c = client({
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

describe('SlowQueriesService.report', () => {
  const { SlowQueriesService } = require('./slow-queries.service');
  const NOT_INSTALLED = { available: false, reason: 'not_installed', hint: 'x' };
  const OK = { available: true, generatedAt: 'now', queries: [] };

  it('enables the extension through the admin connection when it is missing, then reads again', async () => {
    const reads = [NOT_INSTALLED, OK];
    const db = {
      withProjectDb: jest.fn(async () => reads.shift()),
      setExtension: jest.fn(async () => ({ message: 'Extension enabled' })),
    };
    const r = await new SlowQueriesService(db).report('p1', 'u1');
    expect(db.setExtension).toHaveBeenCalledWith('p1', 'u1', { name: 'pg_stat_statements', enabled: true });
    expect(r).toBe(OK);
  });

  it('does not touch the extension when the library is not preloaded', async () => {
    const db = { withProjectDb: jest.fn(async () => ({ available: false, reason: 'not_preloaded', hint: 'y' })), setExtension: jest.fn() };
    const r = await new SlowQueriesService(db).report('p1', 'u1');
    expect(db.setExtension).not.toHaveBeenCalled();
    expect(r).toMatchObject({ reason: 'not_preloaded' });
  });

  it('returns the first answer when the extension cannot be enabled', async () => {
    const db = { withProjectDb: jest.fn(async () => NOT_INSTALLED), setExtension: jest.fn(async () => { throw new Error('no'); }) };
    expect(await new SlowQueriesService(db).report('p1', 'u1')).toBe(NOT_INSTALLED);
  });
});
