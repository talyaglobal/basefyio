/**
 * View preferences kept in the browser (panel widths, filters, open panels).
 * A full or blocked browser storage throws on access; a preference is never worth
 * a broken page, so reads then answer null and writes are dropped.
 */
export function readPreference(key: string, area: 'local' | 'session' = 'local'): string | null {
  try {
    return (area === 'local' ? window.localStorage : window.sessionStorage).getItem(key);
  } catch {
    return null;
  }
}

export function savePreference(key: string, value: string, area: 'local' | 'session' = 'local'): void {
  try {
    (area === 'local' ? window.localStorage : window.sessionStorage).setItem(key, value);
  } catch {
    // Not kept for the next visit; the page itself goes on with the new value.
  }
}
