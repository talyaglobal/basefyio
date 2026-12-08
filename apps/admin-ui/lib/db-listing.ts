/** The read-only Database tabs (#41). */
export type ReadOnlyDbTab = 'schemas' | 'columns' | 'enums';

/** Rows of a read-only tab that contain the filter text in one of the listed fields, ignoring case. */
export function filterDbRows<T extends Record<string, unknown>>(tab: ReadOnlyDbTab, rows: T[], filter: string): T[] {
  const f = filter.trim().toLowerCase();
  if (!f) return rows;
  const fields =
    tab === 'columns' ? ['schema', 'table', 'name', 'type'] : tab === 'enums' ? ['schema', 'name', 'values'] : ['name', 'owner'];
  return rows.filter((r) =>
    fields.some((k) => {
      const v = r[k];
      return String(Array.isArray(v) ? v.join(' ') : (v ?? '')).toLowerCase().includes(f);
    }),
  );
}

/** The role attributes worth showing, in words. */
export function roleAttributes(r: {
  canLogin: boolean;
  isSuperuser: boolean;
  canCreateRole: boolean;
  canCreateDb: boolean;
  bypassRls: boolean;
  inherit: boolean;
  connectionLimit: number;
}): string[] {
  const out: string[] = [r.canLogin ? 'can log in' : 'no login'];
  if (r.isSuperuser) out.push('superuser');
  if (r.canCreateRole) out.push('creates roles');
  if (r.canCreateDb) out.push('creates databases');
  if (r.bypassRls) out.push('bypasses RLS');
  if (!r.inherit) out.push('no inherit');
  if (r.connectionLimit >= 0) out.push(`${r.connectionLimit} connections max`);
  return out;
}
