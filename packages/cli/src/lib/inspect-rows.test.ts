import { describe, expect, it } from 'vitest';
import { EXACT_COUNT_MAX_TABLES, formatRowCount, quoteIdent, rowCounts } from './inspect-rows.js';

function fakePool(counts: Record<string, string | Error>) {
  const queries: string[] = [];
  const client = {
    query: async (sql: string) => {
      queries.push(sql);
      const m = /FROM public\."((?:[^"]|"")*)"/.exec(sql);
      if (!m) return { rows: [] };
      const v = counts[m[1].replace(/""/g, '"')];
      if (v instanceof Error) throw v;
      return { rows: [{ n: v }] };
    },
    release: () => {},
  };
  return { pool: { connect: async () => client } as never, queries };
}

describe('formatRowCount', () => {
  it('prints an exact count as is', () => {
    expect(formatRowCount('1234', true)).toBe((1234).toLocaleString());
  });
  it('marks a planner estimate with ~', () => {
    expect(formatRowCount(50, false)).toBe('~50');
  });
  it('prints a dash for -1 (never analyzed) and for missing values', () => {
    expect(formatRowCount(-1, false)).toBe('—');
    expect(formatRowCount(null, false)).toBe('—');
  });
  it('prints an exact zero', () => {
    expect(formatRowCount('0', true)).toBe('0');
  });
});

describe('quoteIdent', () => {
  it('doubles embedded quotes', () => {
    expect(quoteIdent('a"b')).toBe('"a""b"');
  });
});

describe('rowCounts', () => {
  it('replaces an estimate of -1 with the exact count', async () => {
    const { pool } = fakePool({ t_hidden: '3' });
    expect(await rowCounts(pool, [{ table_name: 't_hidden', est_rows: -1 }])).toEqual(['3']);
  });

  it('falls back to the estimate when the count fails', async () => {
    const { pool } = fakePool({ big: new Error('canceling statement due to statement timeout') });
    const out = await rowCounts(pool, [{ table_name: 'big', est_rows: 9000 }]);
    expect(out).toEqual([`~${(9000).toLocaleString()}`]);
  });

  it('shows a dash when the count fails on a never-analyzed table', async () => {
    const { pool } = fakePool({ x: new Error('permission denied') });
    expect(await rowCounts(pool, [{ table_name: 'x', est_rows: -1 }])).toEqual(['—']);
  });

  it('sets a statement timeout and counts at most the limit', async () => {
    const tables = Array.from({ length: EXACT_COUNT_MAX_TABLES + 5 }, (_, i) => ({
      table_name: `t${i}`,
      est_rows: -1,
    }));
    const counts = Object.fromEntries(tables.map((t) => [t.table_name, '1']));
    const { pool, queries } = fakePool(counts);
    const out = await rowCounts(pool, tables);
    expect(queries[0]).toMatch(/statement_timeout/);
    expect(queries.filter((q) => q.includes('count(*)'))).toHaveLength(EXACT_COUNT_MAX_TABLES);
    expect(out[0]).toBe('1');
    expect(out[EXACT_COUNT_MAX_TABLES]).toBe('—');
  });
});
