import { describe, expect, it } from 'vitest';
import { clearStoredQueryTabs, stripStoredQueryResults, type StorageLike } from '../query-storage';

function memoryStore(seed: Record<string, string>): StorageLike & { dump(): Record<string, string> } {
  const m = new Map(Object.entries(seed));
  return {
    get length() {
      return m.size;
    },
    key: (i: number) => [...m.keys()][i] ?? null,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    dump: () => Object.fromEntries(m),
  };
}

const tabs = (result: unknown) =>
  JSON.stringify({ tabs: [{ id: 't1', title: 'SQL 1', query: 'select * from users', result, error: null }], activeTabId: 't1' });

describe('stripStoredQueryResults', () => {
  it('removes result rows of every project but keeps the query text', () => {
    const rows = { rows: [{ email: 'a@b.c' }], fields: [{ name: 'email' }] };
    const store = memoryStore({
      basefyio_sql_editor_tabs_p1: tabs(rows),
      basefyio_sql_editor_tabs_p2: tabs(rows),
      basefyio_query_editor_tabs_p3: tabs(rows),
      basefyio_active_team: 'keep',
    });
    expect(stripStoredQueryResults([store])).toBe(3);
    const d = store.dump();
    for (const k of ['basefyio_sql_editor_tabs_p1', 'basefyio_sql_editor_tabs_p2', 'basefyio_query_editor_tabs_p3']) {
      const parsed = JSON.parse(d[k]);
      expect(parsed.tabs[0].result).toBeNull();
      expect(parsed.tabs[0].query).toBe('select * from users');
      expect(d[k]).not.toContain('a@b.c');
    }
    expect(d.basefyio_active_team).toBe('keep');
  });

  it('leaves clean and unreadable entries alone', () => {
    const store = memoryStore({ basefyio_sql_editor_tabs_p1: tabs(null), basefyio_sql_editor_tabs_p2: '{not json' });
    expect(stripStoredQueryResults([store])).toBe(0);
    expect(store.dump().basefyio_sql_editor_tabs_p2).toBe('{not json');
  });
});

describe('clearStoredQueryTabs', () => {
  it('removes only the query tab entries, in every store', () => {
    const a = memoryStore({ basefyio_sql_editor_tabs_p1: tabs(null), basefyio_query_editor_tabs_p2: tabs(null), other: '1' });
    const b = memoryStore({ basefyio_sql_editor_tabs_p9: tabs(null) });
    expect(clearStoredQueryTabs([a, b])).toBe(3);
    expect(Object.keys(a.dump())).toEqual(['other']);
    expect(Object.keys(b.dump())).toEqual([]);
  });
});
