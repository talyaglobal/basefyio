import { describe, expect, it } from 'vitest';
import { rowsForJson } from '../result-json';

describe('rowsForJson', () => {
  const fields = [
    { name: 'n', dataTypeId: 1700 },
    { name: 'city', dataTypeId: 25 },
  ];
  it('turns numeric strings into numbers', () => {
    expect(rowsForJson([{ n: '12.5', city: 'Istanbul' }], fields)).toEqual([{ n: 12.5, city: 'Istanbul' }]);
    expect(rowsForJson([{ n: '12.50', city: 'x' }], fields)[0].n).toBe(12.5);
  });
  it('keeps text columns and null untouched', () => {
    expect(rowsForJson([{ n: null, city: '7' }], fields)).toEqual([{ n: null, city: '7' }]);
  });
  it('keeps strings that would lose precision', () => {
    expect(rowsForJson([{ n: '12345678901234567890', city: 'x' }], fields)[0].n).toBe('12345678901234567890');
    expect(rowsForJson([{ n: '0.1234567890123456789', city: 'x' }], fields)[0].n).toBe('0.1234567890123456789');
  });
});
