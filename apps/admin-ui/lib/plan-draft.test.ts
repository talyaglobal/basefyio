import { describe, expect, it } from 'vitest';
import type { ManagementPlan } from '@/lib/types';
import { isPlanDraftDirty, planChanges, planToDraft, priceInCents } from './plan-draft';

const GB = 1024 ** 3;
const plan: ManagementPlan = {
  id: 'p1',
  name: 'pro',
  displayName: 'Pro',
  priceMonthly: 2500,
  maxProjects: 10,
  maxStorageBytes: String(100 * GB + 12345),
  maxTeamMembers: null,
  maxDbSizeBytes: '0',
  maxApiRequests: 1000,
  maxBandwidthBytes: null,
  maxMau: null,
  isPublic: true,
};
const edited = (patch: Partial<ReturnType<typeof planToDraft>>) => planChanges(plan, { ...planToDraft(plan), ...patch });

describe('plan drafts', () => {
  it('an untouched plan is not dirty and changes nothing', () => {
    expect(isPlanDraftDirty(plan, planToDraft(plan))).toBe(false);
    expect(edited({})).toEqual({ changes: {} });
  });

  it('sends the edited field only, so rounded limits are not rewritten', () => {
    expect(edited({ displayName: ' Pro+ ' })).toEqual({ changes: { displayName: 'Pro+' } });
  });

  it.each(['', ' ', 'abc', '-5', '49,90'])('refuses the price %j instead of making the plan free', (typed) => {
    expect(edited({ priceMonthlyDollars: typed })).toHaveProperty('error');
    expect(priceInCents(typed)).toBeNull();
  });

  it('keeps cents exact and allows an intended 0', () => {
    expect(edited({ priceMonthlyDollars: '49.90' })).toEqual({ changes: { priceMonthly: 4990 } });
    expect(edited({ priceMonthlyDollars: '0' })).toEqual({ changes: { priceMonthly: 0 } });
  });

  it('refuses an unreadable limit instead of making it unlimited', () => {
    expect(edited({ maxProjects: '1.5' })).toHaveProperty('error');
    expect(edited({ maxStorageValue: 'x' })).toHaveProperty('error');
    expect(edited({ maxProjects: '' })).toEqual({ changes: { maxProjects: null } });
  });

  it('shows a limit of 0 as 0, not as unlimited', () => {
    expect(planToDraft(plan).maxDbValue).toBe('0');
  });

  it('a changed unit changes the limit; the unit of an unlimited one does not', () => {
    expect(edited({ maxStorageUnit: 'MB' })).toEqual({ changes: { maxStorageBytes: String(100 * 1024 ** 2) } });
    expect(edited({ maxBandwidthUnit: 'MB' })).toEqual({ changes: {} });
  });
});
