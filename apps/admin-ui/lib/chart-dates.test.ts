import { describe, expect, it } from 'vitest';
import { formatChartDate, utcTimeWithLocal } from './chart-dates';

describe('formatChartDate', () => {
  it('formats Search Console and GA4 days as a short month and day', () => {
    expect(formatChartDate('2026-09-24', 'en-US')).toBe('Sep 24');
    expect(formatChartDate('20260924', 'en-US')).toBe('Sep 24');
    expect(formatChartDate('2026-12-01T10:00:00Z', 'en-US')).toBe('Dec 1');
  });

  it('is not shifted by the machine time zone', () => {
    expect(formatChartDate('2026-01-01', 'en-US')).toBe('Jan 1');
  });

  it('keeps an unreadable value as it came', () => {
    expect(formatChartDate('n/a', 'en-US')).toBe('n/a');
  });
});

describe('utcTimeWithLocal', () => {
  const now = new Date('2026-12-17T12:00:00Z');
  it('prints both zones explicitly', () => {
    expect(utcTimeWithLocal(8, now, 'en-GB', 'Europe/Istanbul')).toBe('08:00 UTC (11:00 Europe/Istanbul)');
  });
  it('does not repeat itself for UTC', () => {
    expect(utcTimeWithLocal(8, now, 'en-GB', 'UTC')).toBe('08:00 UTC');
  });
  it('falls back to the UTC label for an unknown zone', () => {
    expect(utcTimeWithLocal(8, now, 'en-GB', 'Nope/Zone')).toBe('08:00 UTC');
  });
});
