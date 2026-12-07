import { describe, expect, it } from 'vitest';
import { customerPlanLabel, isInternalPlan } from '../plan-label';

describe('customer plan label (#331)', () => {
  it('hides the internal Legacy plan from customers', () => {
    expect(customerPlanLabel({ name: 'legacy', displayName: 'Legacy' })).toBeNull();
    expect(isInternalPlan({ name: 'legacy' })).toBe(true);
  });

  it('shows it to root and shows every other plan', () => {
    expect(customerPlanLabel({ name: 'legacy', displayName: 'Legacy' }, true)).toBe('Legacy');
    expect(customerPlanLabel({ name: 'free', displayName: 'Free' })).toBe('Free');
    expect(customerPlanLabel(null)).toBeNull();
  });
});
