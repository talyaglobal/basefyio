import { describe, expect, it } from 'vitest';
import { isFreePlan, ownsFreeOrganization } from './owns-free-org';

const free = { name: 'free', displayName: 'Free', priceMonthly: 0 };
const pro = { name: 'pro', displayName: 'Pro', priceMonthly: 2000 };

describe('ownsFreeOrganization', () => {
  it('counts an owned team with no plan', () => {
    expect(ownsFreeOrganization([{ role: 'OWNER', plan: null }])).toBe(true);
    expect(ownsFreeOrganization([{ role: 'OWNER' }])).toBe(true);
  });

  it('counts an owned team whose plan costs nothing', () => {
    expect(ownsFreeOrganization([{ role: 'OWNER', plan: free }])).toBe(true);
  });

  it('counts any plan that costs nothing, whatever its name, and not a paid one', () => {
    // a plan that is not called "free" but costs nothing is still free (the server rule)
    expect(ownsFreeOrganization([{ role: 'OWNER', plan: { name: 'trial', displayName: 'Trial', priceMonthly: 0 } }])).toBe(true);
    expect(ownsFreeOrganization([{ role: 'OWNER', plan: pro }])).toBe(false);
  });

  it('does not count teams the person only administers or belongs to', () => {
    expect(ownsFreeOrganization([{ role: 'ADMIN', plan: free }, { role: 'MEMBER', plan: null }])).toBe(false);
  });

  it('finds the free one among several', () => {
    expect(ownsFreeOrganization([{ role: 'OWNER', plan: pro }, { role: 'OWNER', plan: free }])).toBe(true);
  });

  it('falls back to the plan name when an older API sends no price', () => {
    expect(isFreePlan({ name: 'free', displayName: 'Free' })).toBe(true);
    expect(isFreePlan({ name: 'legacy', displayName: 'Legacy' })).toBe(true);
    expect(isFreePlan({ name: 'pro', displayName: 'Pro' })).toBe(false);
  });
});
