/**
 * Browser-storage hygiene for the SQL and data-query editors (feedback #71).
 *
 * Both editors keep their open tabs per project (`basefyio_sql_editor_tabs_<project>`,
 * `basefyio_query_editor_tabs_<project>`). Current versions write the query text only, but older
 * versions also stored result rows, and those entries stay behind for every project that is not
 * reopened. `stripStoredQueryResults` removes the rows from every project's entry (the query text
 * is kept); `clearStoredQueryTabs` removes the entries entirely and runs on an explicit sign-out.
 */

export const QUERY_TAB_KEY_PREFIXES = ['basefyio_sql_editor_tabs_', 'basefyio_query_editor_tabs_'] as const;

export type StorageLike = Pick<Storage, 'length' | 'key' | 'getItem' | 'setItem' | 'removeItem'>;

function queryTabKeys(store: StorageLike): string[] {
  const keys: string[] = [];
  for (let i = 0; i < store.length; i++) {
    const k = store.key(i);
    if (k && QUERY_TAB_KEY_PREFIXES.some((p) => k.startsWith(p))) keys.push(k);
  }
  return keys;
}

/** Drop result rows from every stored tab of every project. Returns how many entries were rewritten. */
export function stripStoredQueryResults(stores: StorageLike[]): number {
  let rewritten = 0;
  for (const store of stores) {
    try {
      for (const key of queryTabKeys(store)) {
        try {
          const raw = store.getItem(key);
          if (!raw) continue;
          const parsed = JSON.parse(raw) as { tabs?: Array<Record<string, unknown>> };
          if (!Array.isArray(parsed.tabs)) continue;
          if (!parsed.tabs.some((t) => t && t.result != null)) continue;
          store.setItem(key, JSON.stringify({ ...parsed, tabs: parsed.tabs.map((t) => ({ ...t, result: null })) }));
          rewritten++;
        } catch {
          // an unreadable entry is left as it is
        }
      }
    } catch {
      // storage blocked
    }
  }
  return rewritten;
}

/** Remove every stored query tab of every project (used on sign-out). Returns how many keys were removed. */
export function clearStoredQueryTabs(stores: StorageLike[]): number {
  let removed = 0;
  for (const store of stores) {
    try {
      for (const key of queryTabKeys(store)) {
        store.removeItem(key);
        removed++;
      }
    } catch {
      // storage blocked
    }
  }
  return removed;
}

/** The browser's own stores, skipping any that are blocked. */
export function browserStores(): StorageLike[] {
  const out: StorageLike[] = [];
  for (const name of ['sessionStorage', 'localStorage'] as const) {
    try {
      out.push(window[name]);
    } catch {
      // blocked
    }
  }
  return out;
}
