import { describe, expect, it } from 'vitest';
import { formatInstant, utcIso } from '../format';

describe('formatInstant (#454)', () => {
  it('prints date, 24-hour time and the zone, for a pinned zone', () => {
    expect(formatInstant('2026-12-12T23:10:00Z', 'Europe/Istanbul')).toBe('Dec 13, 2026, 02:10 GMT+3');
    expect(formatInstant('2026-12-12T23:10:00Z', 'UTC')).toBe('Dec 12, 2026, 23:10 UTC');
  });

  it('never prints hour 24 at midnight', () => {
    expect(formatInstant('2026-12-13T00:05:00Z', 'UTC')).toBe('Dec 13, 2026, 00:05 UTC');
  });

  it('shows a dash for a missing or invalid value', () => {
    expect(formatInstant(null)).toBe('—');
    expect(formatInstant('')).toBe('—');
    expect(formatInstant('not a date')).toBe('—');
  });
});

describe('utcIso', () => {
  it('gives the UTC instant for a tooltip', () => {
    expect(utcIso('2026-12-13T02:10:00+03:00')).toBe('2026-12-12T23:10:00.000Z');
    expect(utcIso(undefined)).toBe('');
  });
});
