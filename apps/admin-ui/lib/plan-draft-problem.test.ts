import { createTranslator } from 'next-intl';
import { describe, expect, it } from 'vitest';
import messages from '@/messages/en/consoleAdminPlans.json';
import type { ManagementPlan } from '@/lib/types';
import { planChanges, planToDraft, type PlanDraft } from './plan-draft';
import { planDraftProblem } from './plan-draft-problem';

const plan: ManagementPlan = {
  id: 'p1',
  name: 'pro',
  displayName: 'Pro',
  priceMonthly: 2500,
  maxProjects: 10,
  maxStorageBytes: '1073741824',
  maxTeamMembers: null,
  maxDbSizeBytes: '0',
  maxApiRequests: 1000,
  maxBandwidthBytes: null,
  maxMau: null,
  isPublic: true,
};
const t = createTranslator({ locale: 'en', messages: { plans: messages }, namespace: 'plans' });

describe('planDraftProblem', () => {
  it.each<Partial<PlanDraft>>([
    { displayName: ' ' },
    { priceMonthlyDollars: '' },
    { maxProjects: '1.5' },
    { maxTeamMembers: '-1' },
    { maxApiRequests: 'x' },
    { maxStorageValue: '-1' },
    { maxDbValue: 'x' },
    { maxBandwidthValue: '-2', maxBandwidthUnit: 'MB' },
    // The first field that is refused, like planChanges().
    { maxBandwidthValue: 'x', maxProjects: 'x' },
  ])('says in English what planChanges() says: %o', (patch) => {
    const draft = { ...planToDraft(plan), ...patch };
    const problem = planDraftProblem(plan, draft);
    const read = planChanges(plan, draft);
    expect(problem).not.toBeNull();
    expect(t(`problem.${problem!}`, { plan: 'Pro' })).toBe('error' in read ? read.error : null);
  });

  it('finds nothing in a draft that can be sent', () => {
    expect(planDraftProblem(plan, planToDraft(plan))).toBeNull();
    expect(planDraftProblem(plan, { ...planToDraft(plan), maxProjects: '', maxDbValue: '2.5', isPublic: false })).toBeNull();
  });
});
