import { describe, expect, it } from 'vitest';
import { formatLimitBytes, formatPlanUsd, planLimitRows } from './plan-display';

describe('plan display', () => {
  it('shows cents as dollars, not as a bigger number', () => {
    expect(formatPlanUsd(2000)).toBe('$20');
    expect(formatPlanUsd(45000)).toBe('$450');
    expect(formatPlanUsd(2050)).toBe('$20.50');
  });

  it('formats sizes and missing caps', () => {
    expect(formatLimitBytes(String(30 * 1024 ** 3))).toBe('30 GB');
    expect(formatLimitBytes(null)).toBe('No limit');
  });

  it('lists the same six limits, bandwidth included', () => {
    const rows = planLimitRows({ name: 'pro', displayName: 'Pro', priceMonthly: 2000, maxProjects: 10, maxBandwidthBytes: String(50 * 1024 ** 3) });
    expect(rows.map((r) => r[0])).toEqual(['Projects', 'Database size', 'File storage', 'API requests per month', 'Bandwidth per month', 'Monthly active users']);
    expect(rows[4][1]).toBe('50 GB');
  });
});
