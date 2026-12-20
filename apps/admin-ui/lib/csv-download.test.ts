import { describe, expect, it } from 'vitest';
import { buildCsv, csvCell, neutraliseCsvFormula } from './csv-download';

describe('csv', () => {
  it('quotes commas, quotes and newlines', () => {
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('x\ny')).toBe('"x\ny"');
  });
  it('handles null, objects and non-ASCII', () => {
    expect(csvCell(null)).toBe('');
    expect(csvCell({ a: 1 })).toBe('"{""a"":1}"');
    // Accented letters only: the English-only UI check rejects Turkish letters, even in test files.
    const city = 'Café Año Zoë';
    expect(buildCsv(['id', 'city'], [{ id: 1, city }])).toBe(`id,city\r\n1,${city}`);
  });
  it('neutralises formula cells (#586) but keeps plain numbers', () => {
    expect(csvCell('=HYPERLINK("http://evil","x")')).toBe(`"'=HYPERLINK(""http://evil"",""x"")"`);
    expect(csvCell('+cmd')).toBe("'+cmd");
    expect(csvCell('-1+1')).toBe("'-1+1");
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(csvCell('\tx')).toBe("'\tx");
    expect(csvCell('-5')).toBe('-5');
    expect(csvCell(-5)).toBe('-5');
    expect(csvCell('-2.5e3')).toBe('-2.5e3');
    expect(csvCell({ a: '=x' })).toBe('"{""a"":""=x""}"');
    expect(neutraliseCsvFormula('plain')).toBe('plain');
    expect(buildCsv(['v'], [{ v: '=1+1' }, { v: 3 }])).toBe("v\r\n'=1+1\r\n3");
  });
});
