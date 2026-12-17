import { describe, expect, it } from 'vitest';
import { A3_TO_A2, countryName } from './country-names';

describe('country-names', () => {
  it('covers all 249 ISO 3166-1 codes plus Kosovo', () => {
    expect(Object.keys(A3_TO_A2)).toHaveLength(250);
  });

  it('maps every alpha-3 code to a distinct alpha-2 code', () => {
    const a2 = Object.values(A3_TO_A2);
    expect(new Set(a2).size).toBe(a2.length);
    for (const [a3, two] of Object.entries(A3_TO_A2)) {
      expect(a3).toMatch(/^[A-Z]{3}$/);
      expect(two).toMatch(/^[A-Z]{2}$/);
    }
  });

  it('resolves a name for every code, never the raw code', () => {
    for (const a3 of Object.keys(A3_TO_A2)) {
      expect(countryName(a3), a3).not.toBe(a3);
    }
  });

  it('accepts lower-case Search Console codes', () => {
    expect(countryName('ven')).toBe('Venezuela');
    expect(countryName('bra')).toBe('Brazil');
    expect(countryName('tur')).toMatch(/^T.rkiye$|^Turkey$/);
  });

  it('passes alpha-2 codes through and keeps unknown codes readable', () => {
    expect(countryName('DE')).toBe('Germany');
    expect(countryName('zzz')).toBe('ZZZ');
  });
});
