import { describe, expect, it } from 'vitest';
import { formatDateInputValue, formatNumber, shortId } from '../format';

describe('formatDateInputValue (#83)', () => {
  it('prints a date input value as "MMM d, yyyy" in English whatever the browser locale', () => {
    expect(formatDateInputValue('2026-12-19')).toBe('Dec 19, 2026');
    expect(formatDateInputValue('2026-01-05')).toBe('Jan 5, 2026');
  });

  it('returns an empty string for an empty or invalid value', () => {
    expect(formatDateInputValue('')).toBe('');
    expect(formatDateInputValue(null)).toBe('');
    expect(formatDateInputValue('2026-02-31')).toBe('');
    expect(formatDateInputValue('19.12.2026')).toBe('');
  });
});

describe('shortId (#83)', () => {
  it('cuts a UUID to its first 8 characters', () => {
    expect(shortId('9f8e7d6c-1234-4abc-8def-0123456789ab')).toBe('9f8e7d6c…');
  });
  it('keeps short ids whole and trims long non-UUID ids', () => {
    expect(shortId('trace-1')).toBe('trace-1');
    expect(shortId('0123456789abcdef0123456789abcdef')).toBe('0123456789ab…');
    expect(shortId(undefined)).toBe('');
  });
});

describe('page counts use a thousands separator (#83)', () => {
  it('formats 1190858 as 1,190,858', () => {
    expect(formatNumber(1190858)).toBe('1,190,858');
  });
});
