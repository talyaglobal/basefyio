import { describe, expect, it } from 'vitest';
import { buildCsv, csvCell } from './csv-download';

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
});
