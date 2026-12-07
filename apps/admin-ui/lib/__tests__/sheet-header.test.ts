import { describe, expect, it } from 'vitest';
import { detectHeaderRow, splitSheet } from '../sheet-header';

describe('sheet header detection (#323)', () => {
  it('skips a title line and a blank line above the table', () => {
    const rows = [
      ['Checks — every question both sides are scored on, 3 Dec 2026'],
      [],
      ['Category', 'Question', 'basefyio', 'Other'],
      ['Auth', 'Has 2FA?', 'yes', 'yes'],
    ];
    expect(detectHeaderRow(rows)).toBe(2);
    const s = splitSheet(rows, 100);
    expect(s.headers).toEqual(['Category', 'Question', 'basefyio', 'Other']);
    expect(s.rows).toEqual([['Auth', 'Has 2FA?', 'yes', 'yes']]);
  });

  it('keeps row 0 for an ordinary sheet and for a one-column sheet', () => {
    expect(detectHeaderRow([['a', 'b'], [1, 2]])).toBe(0);
    expect(detectHeaderRow([['name'], ['x'], ['y']])).toBe(0);
  });

  it('caps the rows and says when it did', () => {
    const rows = [['a', 'b'], ...Array.from({ length: 5 }, (_, i) => [i, i])];
    expect(splitSheet(rows, 3)).toMatchObject({ capped: true });
    expect(splitSheet(rows, 3).rows).toHaveLength(3);
    expect(splitSheet(rows, 10)).toMatchObject({ capped: false });
  });
});
