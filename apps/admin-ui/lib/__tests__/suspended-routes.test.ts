import { describe, expect, it } from 'vitest';
import { isOpenWhileSuspended, suspendedRedirect } from '../suspended-routes';

// #345 / #346: a suspended account bounced between /dashboard/billing and the
// organization billing page forever.
describe('suspendedRedirect', () => {
  const org = '/dashboard/org/fiuq4991jeymtvp8jua6/billing';

  it('never redirects away from the organization billing page (the loop)', () => {
    expect(suspendedRedirect(org, org)).toBeNull();
    expect(suspendedRedirect(`${org}?addCard=1`.split('?')[0], org)).toBeNull();
  });

  it('never redirects away from the old billing address either', () => {
    expect(suspendedRedirect('/dashboard/billing', org)).toBeNull();
  });

  it('keeps account and feedback open, sends everything else to billing', () => {
    expect(suspendedRedirect('/dashboard/account', org)).toBeNull();
    expect(suspendedRedirect('/dashboard/account/security', org)).toBeNull();
    expect(suspendedRedirect('/dashboard/feedbacks', org)).toBeNull();
    expect(suspendedRedirect('/dashboard/projects', org)).toBe(org);
    expect(suspendedRedirect('/dashboard/org/fiuq4991jeymtvp8jua6/members', org)).toBe(org);
    expect(suspendedRedirect('/dashboard/projects', '/dashboard/billing')).toBe('/dashboard/billing');
  });

  it('does not treat a lookalike prefix as open', () => {
    expect(isOpenWhileSuspended('/dashboard/billingx')).toBe(false);
    expect(isOpenWhileSuspended('/dashboard/accounts-export')).toBe(false);
  });
});
