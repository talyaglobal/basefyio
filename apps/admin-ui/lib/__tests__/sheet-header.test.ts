import { describe, expect, it } from 'vitest';
import { detectHeaderRow, isSheetFileName, splitSheet } from '../sheet-header';

describe('sheet file type (#301)', () => {
  it('accepts spreadsheets and refuses everything else', () => {
    expect(isSheetFileName('a.xlsx')).toBe(true);
    expect(isSheetFileName('A.CSV')).toBe(true);
    expect(isSheetFileName('old.xls')).toBe(true);
    expect(isSheetFileName('photo.png')).toBe(false);
    expect(isSheetFileName('xlsx')).toBe(false);
  });
});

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

  it('turns a blank header cell (a hole in the XLSX row) into an empty string, not a hole', () => {
    // eslint-disable-next-line no-sparse-arrays
    const header = ['Category', , 'Score'] as unknown[];
    const s = splitSheet([header, ['Auth', 'x', 9]], 10);
    expect(s.headers).toEqual(['Category', '', 'Score']);
    expect(JSON.parse(JSON.stringify(s.headers))).toEqual(['Category', '', 'Score']);
  });
});
