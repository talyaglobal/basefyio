import { describe, expect, it } from 'vitest';
import { auditFilterKey } from './audit-log-filters';

describe('auditFilterKey', () => {
  it('treats ALL, empty and missing values as no filter', () => {
    expect(auditFilterKey({ severity: 'ALL', success: 'ALL', search: '  ' })).toBe(auditFilterKey({}));
  });

  it('differs as soon as any filter is set, so unfiltered rows are not shown for it', () => {
    const none = auditFilterKey({});
    expect(auditFilterKey({ severity: 'HIGH' })).not.toBe(none);
    expect(auditFilterKey({ dateFrom: '2026-12-01' })).not.toBe(none);
    expect(auditFilterKey({ dateTo: '2026-12-01' })).not.toBe(none);
    expect(auditFilterKey({ success: 'FAILED' })).not.toBe(none);
    expect(auditFilterKey({ search: 'login' })).not.toBe(none);
  });

  it('does not confuse a date in one field with the same date in the other', () => {
    expect(auditFilterKey({ dateFrom: '2026-12-01' })).not.toBe(auditFilterKey({ dateTo: '2026-12-01' }));
  });

  it('ignores surrounding whitespace in the search', () => {
    expect(auditFilterKey({ search: ' login ' })).toBe(auditFilterKey({ search: 'login' }));
  });
});
