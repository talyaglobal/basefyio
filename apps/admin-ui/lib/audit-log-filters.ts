/** The audit-log filters a list of rows was read with. */
export interface AuditLogFilters {
  search?: string;
  severity?: string;
  success?: string;
  dateFrom?: string;
  dateTo?: string;
}

/**
 * A stable key for a set of audit-log filters. The table shows its rows only while the
 * key they were read with equals the key of the filters on screen, so a pending, slow or
 * failed filtered request never leaves the previous (e.g. unfiltered) rows and total
 * looking like the filtered result.
 */
export function auditFilterKey(f: AuditLogFilters): string {
  const norm = (v: string | undefined, none = '') => {
    const t = (v ?? '').trim();
    return t === '' || t === 'ALL' ? none : t;
  };
  return JSON.stringify([
    norm(f.search),
    norm(f.severity),
    norm(f.success),
    norm(f.dateFrom),
    norm(f.dateTo),
  ]);
}
