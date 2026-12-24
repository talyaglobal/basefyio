import { computeOptionsFor, computeTierRefusal, dedicatedSizeFor } from './project-compute';

describe('compute tiers', () => {
  it('size dedicated tiers from the billing tier table', () => {
    expect(dedicatedSizeFor('shared')).toBeNull();
    expect(dedicatedSizeFor('micro')).toEqual({ cpuMillis: 250, memoryMb: 512 });
    expect(dedicatedSizeFor('xl')).toEqual({ cpuMillis: 4000, memoryMb: 8192 });
  });

  it('always allow shared compute', () => {
    expect(computeTierRefusal('shared', { planDedicated: false, planDisplayName: 'Free', regionHasCapacity: false })).toBeNull();
  });

  it('refuse a dedicated size on a plan without one, naming the plan', () => {
    expect(computeTierRefusal('micro', { planDedicated: false, planDisplayName: 'Free', regionHasCapacity: true })?.message).toBe(
      'Dedicated compute is not available on the Free plan',
    );
  });

  it('refuse a dedicated size where no host can run one, on every plan, before naming the plan', () => {
    const msg = 'Dedicated compute is not available yet. Create the project with Shared compute.';
    expect(computeTierRefusal('small', { planDedicated: true, planDisplayName: 'Pro', regionHasCapacity: false })?.message).toBe(msg);
    expect(computeTierRefusal('micro', { planDedicated: false, planDisplayName: 'Free', regionHasCapacity: false })?.message).toBe(msg);
    expect(computeTierRefusal('small', { planDedicated: true, planDisplayName: 'Pro', regionHasCapacity: true })).toBeNull();
  });

  it('offer shared plus five disabled "Coming soon" tiers while dedicated compute is off, on every plan', () => {
    for (const planDedicated of [false, true]) {
      const o = computeOptionsFor({ planDedicated, planDisplayName: planDedicated ? 'Pro' : 'Free', regionHasCapacity: false });
      expect(o.dedicatedAvailable).toBe(false);
      expect(o.planAllowsDedicated).toBe(planDedicated);
      expect(o.tiers.map((t) => t.id)).toEqual(['shared', 'micro', 'small', 'medium', 'large', 'xl']);
      expect(o.tiers[0]).toMatchObject({ id: 'shared', available: true, reason: null });
      expect(o.tiers.slice(1).every((t) => !t.available && t.reason === 'Coming soon')).toBe(true);
    }
  });

  it('name the plan when a host exists but the plan has no dedicated database, and open the sizes on Pro', () => {
    const free = computeOptionsFor({ planDedicated: false, planDisplayName: 'Free', regionHasCapacity: true });
    expect(free.tiers.slice(1).every((t) => !t.available && t.reason === 'Pro and above')).toBe(true);
    const pro = computeOptionsFor({ planDedicated: true, planDisplayName: 'Pro', regionHasCapacity: true });
    expect(pro.dedicatedAvailable).toBe(true);
    expect(pro.tiers.every((t) => t.available && t.reason === null)).toBe(true);
  });
});
