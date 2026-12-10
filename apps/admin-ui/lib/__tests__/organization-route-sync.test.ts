import { describe, expect, it } from 'vitest';
import { orgSyncStep } from '@/lib/organization-route-sync';

const idea = { id: 'idea-id', publicId: 'idea-pub', organizationId: 'idea-pub' };

describe('organization address and active organization', () => {
  it('waits until the dashboard has restored the last active organization', () => {
    expect(orgSyncStep({ routeId: 'idea-pub', organization: idea, activeTeamId: null, confirmed: false })).toBe('wait');
  });

  it('makes the address win over the restored organization', () => {
    expect(orgSyncStep({ routeId: 'idea-pub', organization: idea, activeTeamId: 'dev-id', confirmed: false })).toBe('adopt-route');
    expect(orgSyncStep({ routeId: 'idea-id', organization: idea, activeTeamId: 'idea-id', confirmed: false })).toBe('in-step');
  });

  it('follows a later pick in the switcher', () => {
    expect(orgSyncStep({ routeId: 'idea-pub', organization: idea, activeTeamId: 'dev-id', confirmed: true })).toBe('follow-pick');
  });

  it('does not act on the previous organization after the address changed', () => {
    expect(orgSyncStep({ routeId: 'dev-pub', organization: idea, activeTeamId: 'dev-id', confirmed: false })).toBe('wait');
  });
});
