import type { Translator } from '@/lib/i18n/translator';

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
}, t: Translator<'database.attributes'>): string[] {
  const out: string[] = [r.canLogin ? t('canLogin') : t('noLogin')];
  if (r.isSuperuser) out.push(t('superuser'));
  if (r.canCreateRole) out.push(t('createsRoles'));
  if (r.canCreateDb) out.push(t('createsDatabases'));
  if (r.bypassRls) out.push(t('bypassesRls'));
  if (!r.inherit) out.push(t('noInherit'));
  if (r.connectionLimit >= 0) out.push(t('connectionsMax', { count: r.connectionLimit, shown: String(r.connectionLimit) }));
  return out;
}
