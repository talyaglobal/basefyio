import { describe, expect, it } from 'vitest';
import { hasOrganizationActionQuery, organizationChoice } from '../organization-choice';

const params = (q: string) => new URLSearchParams(q);

describe('organizationChoice', () => {
  it('asks for an organization under All organizations when there are several', () => {
    expect(organizationChoice({ viewTeamId: 'all', organizationCount: 3, action: false })).toBe('choose');
  });

  it('shows the page once one organization is picked', () => {
    expect(organizationChoice({ viewTeamId: 'team-1', organizationCount: 3, action: false })).toBe('show');
  });

  it('shows the only organization without asking', () => {
    expect(organizationChoice({ viewTeamId: 'all', organizationCount: 1, action: false })).toBe('show');
  });

  it('waits while the organizations are loading', () => {
    expect(organizationChoice({ viewTeamId: 'all', organizationCount: 0, action: false })).toBe('wait');
  });

  it('never blocks a payment, card or integration step', () => {
    expect(organizationChoice({ viewTeamId: 'all', organizationCount: 3, action: true })).toBe('show');
  });
});

describe('hasOrganizationActionQuery', () => {
  it('knows the billing returns and card links', () => {
    expect(hasOrganizationActionQuery(params('addCard=1'))).toBe(true);
    expect(hasOrganizationActionQuery(params('success=true'))).toBe(true);
  });

  it('knows the integration returns', () => {
    expect(hasOrganizationActionQuery(params('github_connected=1'))).toBe(true);
    expect(hasOrganizationActionQuery(params('vercel_error=denied'))).toBe(true);
  });

  it('ignores an ordinary address', () => {
    expect(hasOrganizationActionQuery(params(''))).toBe(false);
    expect(hasOrganizationActionQuery(params('tab=members'))).toBe(false);
  });
});
