import { describe, expect, it } from 'vitest';
import { clampPageSize, pageSizeOptions, planNeededFor, planRowCeiling } from '../page-size';

describe('data editor page size (feedback #589)', () => {
  it('offers the sizes up to the project setting', () => {
    expect(pageSizeOptions(1000)).toEqual([50, 100, 250, 500, 1000]);
    expect(pageSizeOptions(10000)).toEqual([50, 100, 250, 500, 1000, 10000]);
  });

  it('clamps a saved size to the setting', () => {
    expect(clampPageSize(10000, 1000)).toBe(1000);
    expect(clampPageSize(100, 1000)).toBe(100);
    expect(clampPageSize(120, 1000)).toBe(100);
    expect(clampPageSize(NaN, 1000)).toBe(50);
  });

  it('mirrors the plan ceilings (feedback #588)', () => {
    expect(planRowCeiling('free')).toBe(1000);
    expect(planRowCeiling('pro')).toBe(10000);
    expect(planRowCeiling('business')).toBe(100000);
    expect(planRowCeiling('legacy', true)).toBe(100000);
    expect(planRowCeiling(undefined)).toBe(1000);
    expect(planNeededFor(10000)).toBe('Pro');
    expect(planNeededFor(100000)).toBe('Enterprise');
  });
});
