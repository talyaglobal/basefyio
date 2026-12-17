import { describe, expect, it } from 'vitest';
import { ADMIN_TABS, tabFromSearch } from './admin-tabs';

describe('tabFromSearch', () => {
  it('reads every tab key', () => {
    for (const tab of ADMIN_TABS) expect(tabFromSearch(`?tab=${tab}`)).toBe(tab);
  });

  it('keeps old ?tab=teams links working', () => {
    expect(tabFromSearch('?tab=teams')).toBe('organizations');
    expect(tabFromSearch('?foo=1&tab=teams')).toBe('organizations');
  });

  it('falls back to Users', () => {
    expect(tabFromSearch('')).toBe('users');
    expect(tabFromSearch('?tab=nope')).toBe('users');
  });
});
