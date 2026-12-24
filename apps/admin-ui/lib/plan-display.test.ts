import { describe, expect, it } from 'vitest';
import { formatLimitBytes, planLimitRows } from './plan-display';

describe('plan display', () => {
  it('formats sizes, and leaves a missing cap to the caller', () => {
    expect(formatLimitBytes(String(30 * 1024 ** 3))).toBe('30 GB');
    expect(formatLimitBytes(1.5 * 1024 ** 3)).toBe('1.5 GB');
    expect(formatLimitBytes(500 * 1024 ** 2)).toBe('500 MB');
    expect(formatLimitBytes(null)).toBeNull();
  });

  it('lists the same six limits, bandwidth included', () => {
    const rows = planLimitRows({ name: 'pro', displayName: 'Pro', priceMonthly: 2000, maxProjects: 10, maxApiRequests: 1_000_000, maxBandwidthBytes: String(50 * 1024 ** 3) });
    expect(rows).toEqual([['projects', '10'], ['database', null], ['storage', null], ['requests', '1,000,000'], ['bandwidth', '50 GB'], ['mau', null]]);
  });
});
