import { describe, expect, it } from 'vitest';
import { cardGateRedirect } from '@/lib/card-gate';

const gate = (pathname: string, cardRequired: boolean | null = true) =>
  cardGateRedirect({ pathname, billingPath: '/dashboard/org/abc/billing', activeOrgIds: ['abc', 'team-id'], cardRequired });

describe('card gate', () => {
  it('holds the organization pages and its projects on billing', () => {
    for (const path of ['/dashboard', '/dashboard/projects', '/dashboard/projects/p1/data', '/dashboard/team', '/dashboard/org/abc/members']) {
      expect(gate(path), path).toBe('/dashboard/org/abc/billing');
    }
  });

  it('never traps: billing, account, feedback, admin, a new or another organization', () => {
    for (const path of ['/dashboard/org/abc/billing', '/dashboard/billing', '/dashboard/account/api-tokens', '/dashboard/profile',
      '/dashboard/feedbacks', '/dashboard/admin', '/dashboard/org/new', '/dashboard/org/other/billing', '/dashboard/org/other/members', '/console']) {
      expect(gate(path), path).toBeNull();
    }
  });

  it('is open while the answer is unknown or no card is needed', () => {
    expect(gate('/dashboard/projects', null)).toBeNull();
    expect(gate('/dashboard/projects', false)).toBeNull();
  });
});
