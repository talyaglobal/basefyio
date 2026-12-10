import { describe, expect, it } from 'vitest';
import { isBillingPath, isOrganizationPath } from '@/lib/dashboard-nav';

describe('sidebar highlight', () => {
  it('lights Billing, not Organization, on an organization billing page', () => {
    for (const path of ['/dashboard/billing', '/dashboard/org/abc123/billing', '/dashboard/org/abc123/billing/']) {
      expect(isBillingPath(path)).toBe(true);
      expect(isOrganizationPath(path)).toBe(false);
    }
  });

  it('keeps Organization lit on the other organization pages', () => {
    for (const path of ['/dashboard/team', '/dashboard/org/abc123/members', '/dashboard/org/new', '/dashboard/org/billing']) {
      expect(isOrganizationPath(path)).toBe(true);
      expect(isBillingPath(path)).toBe(false);
    }
  });
});
