import {
  sanitizeColumnName,
  dedupeColumnNames,
  inferColumnType,
  castValue,
  detectValueFormat,
  normalizeNumber,
  parseDateValue,
  parseTimestampValue,
} from './type-inferrer';

describe('type-inferrer', () => {
  describe('sanitizeColumnName', () => {
    it('produces a Postgres-safe identifier', () => {
      expect(sanitizeColumnName('First Name', 0)).toMatch(/^[a-z_][a-z0-9_]*$/i);
      expect(sanitizeColumnName('e-mail!', 0)).toMatch(/^[a-z_][a-z0-9_]*$/i);
    });
    it('always returns a non-empty name, even for blank headers', () => {
      expect(sanitizeColumnName('', 3).length).toBeGreaterThan(0);
    });
  });

  describe('dedupeColumnNames', () => {
    it('makes colliding names unique', () => {
      const out = dedupeColumnNames(['a', 'a', 'a']);
      expect(new Set(out).size).toBe(3);
      expect(out[0]).toBe('a');
    });
  });

  describe('inferColumnType', () => {
    it('detects integer, numeric, boolean, and text', () => {
      expect(inferColumnType(['1', '2', '3']).type).toBe('integer');
      expect(inferColumnType(['1.5', '2.5']).type).toBe('numeric');
      expect(inferColumnType(['true', 'false']).type).toBe('boolean');
      expect(inferColumnType(['hello', 'world']).type).toBe('text');
    });
    it('flags nullable when a null/blank value is present', () => {
      expect(inferColumnType(['1', null, '2']).nullable).toBe(true);
      expect(inferColumnType(['1', '2']).nullable).toBe(false);
    });
    it('falls back to text for an all-empty column', () => {
      expect(inferColumnType([null, '', undefined]).type).toBe('text');
    });
  });

  describe('castValue', () => {
    it('casts a valid integer to a number', () => {
      const r = castValue('42', 'integer', false);
      expect(r.ok).toBe(true);
      if (r.ok) expect(typeof r.value).toBe('number');
    });
    it('rejects a non-numeric value for an integer column', () => {
      expect(castValue('abc', 'integer', false).ok).toBe(false);
    });
    it('accepts null when nullable, rejects it when not', () => {
      expect(castValue(null, 'text', true)).toEqual({ ok: true, value: null });
      expect(castValue(null, 'text', false).ok).toBe(false);
    });
  });
});

describe('type-inferrer — Turkish data', () => {
  describe('sanitizeColumnName', () => {
    it('transliterates Turkish letters instead of dropping them', () => {
      expect(sanitizeColumnName('şehir', 0)).toBe('sehir');
      expect(sanitizeColumnName('açıklama', 0)).toBe('aciklama');
      expect(sanitizeColumnName('İl Adı', 0)).toBe('il_adi');
      expect(sanitizeColumnName('Ürün Ğrubu', 0)).toBe('urun_grubu');
    });
  });

  describe('detectValueFormat', () => {
    it('recognizes decimal commas and day-first dates', () => {
      expect(detectValueFormat([['12,5', '31.12.1999'], ['1.234,56', '01.10.2026']])).toEqual({
        decimalSeparator: ',',
        dateOrder: 'DMY',
      });
    });
    it('recognizes decimal dots and month-first dates', () => {
      expect(detectValueFormat([['12.5', '12/31/1999'], ['1,234.56', '01/02/2026']])).toEqual({
        decimalSeparator: '.',
        dateOrder: 'MDY',
      });
    });
    it('does not let ambiguous "1.234" decide the separator', () => {
      expect(detectValueFormat([['1.234'], ['5.678']]).decimalSeparator).toBe('.');
    });
  });

  describe('numbers', () => {
    it('reads Turkish-formatted numbers with the comma separator', () => {
      expect(normalizeNumber('12,5', ',')).toBe('12.5');
      expect(normalizeNumber('1.234,56', ',')).toBe('1234.56');
      expect(normalizeNumber('-1.234.567', ',')).toBe('-1234567');
      expect(normalizeNumber('1 234,5', ',')).toBe('1234.5');
      expect(normalizeNumber('12.5', ',')).toBeNull();
      expect(normalizeNumber('1,234.56', '.')).toBe('1234.56');
    });
    it('infers and casts numeric/integer columns written the Turkish way', () => {
      const fmt = { decimalSeparator: ',' as const, dateOrder: 'DMY' as const };
      expect(inferColumnType(['12,5', '1.234,56'], fmt).type).toBe('numeric');
      expect(inferColumnType(['1.234', '12'], fmt).type).toBe('integer');
      expect(castValue('1.234,56', 'numeric', true, fmt)).toEqual({ ok: true, value: '1234.56' });
      expect(castValue('1.234', 'integer', true, fmt)).toEqual({ ok: true, value: 1234 });
    });
    it('reads native JSON numbers with a dot even in a comma file', () => {
      const fmt = { decimalSeparator: ',' as const, dateOrder: 'DMY' as const };
      expect(castValue(12.5, 'numeric', true, fmt)).toEqual({ ok: true, value: '12.5' });
      expect(inferColumnType([12.5, 3], fmt).type).toBe('numeric');
    });
  });

  describe('dates and timestamps', () => {
    it('reads dd.mm.yyyy and dd.mm.yyyy hh:mm', () => {
      expect(parseDateValue('31.12.1999', 'DMY')).toBe('1999-12-31');
      expect(parseTimestampValue('01.10.2026 10:00', 'DMY')).toBe('2026-10-01 10:00:00');
      expect(castValue('31.12.1999', 'date', true)).toEqual({ ok: true, value: '1999-12-31' });
    });
    it('reads mm/dd/yyyy when the order says month first', () => {
      expect(parseDateValue('12/31/1999', 'MDY')).toBe('1999-12-31');
      expect(parseDateValue('12/31/1999', 'DMY')).toBeNull();
    });
    it('rejects impossible dates', () => {
      expect(parseDateValue('31.02.2026', 'DMY')).toBeNull();
      expect(parseDateValue('2026-02-30', 'DMY')).toBeNull();
    });
    it('accepts a "+03" zone suffix', () => {
      expect(parseTimestampValue('2026-10-01 10:00:00+03', 'DMY')).toBe('2026-10-01 10:00:00+03');
      expect(parseTimestampValue('2026-10-01T10:00Z', 'DMY')).toBe('2026-10-01 10:00:00+00');
      expect(inferColumnType(['2026-10-01 10:00+03']).type).toBe('timestamptz');
    });
  });

  describe('booleans', () => {
    it('accepts evet/hayır in any case', () => {
      expect(inferColumnType(['evet', 'hayır', 'EVET', 'HAYIR']).type).toBe('boolean');
      expect(castValue('Hayır', 'boolean', true)).toEqual({ ok: true, value: false });
      expect(castValue('Doğru', 'boolean', true)).toEqual({ ok: true, value: true });
    });
  });

  describe('empty cells and spaces in text', () => {
    it('defaults to NULL for empty cells and trims text, as before', () => {
      expect(castValue('', 'text', true)).toEqual({ ok: true, value: null });
      expect(castValue('  spaced  ', 'text', true)).toEqual({ ok: true, value: 'spaced' });
    });
    it('can keep empty strings and surrounding spaces when asked', () => {
      const keep = { emptyAsNull: false, trimText: false };
      expect(castValue('', 'text', false, keep)).toEqual({ ok: true, value: '' });
      expect(castValue('  spaced  ', 'text', true, keep)).toEqual({ ok: true, value: '  spaced  ' });
      // NULL stays NULL, and other types still treat an empty cell as NULL.
      expect(castValue('NULL', 'text', true, keep)).toEqual({ ok: true, value: null });
      expect(castValue('', 'integer', true, keep)).toEqual({ ok: true, value: null });
    });
  });

  describe('formula-guard apostrophe (#625)', () => {
    it("strips the apostrophe an export puts before =, +, -, @, tab and CR by default", () => {
      for (const lead of ['=', '+', '-', '@']) {
        expect(castValue(`'${lead}x`, 'text', true)).toEqual({ ok: true, value: `${lead}x` });
      }
      expect(castValue(`'=HYPERLINK("a","b")`, 'text', true)).toEqual({ ok: true, value: '=HYPERLINK("a","b")' });
      expect(castValue("'\tcell", 'text', true)).toEqual({ ok: true, value: 'cell' });
    });
    it('leaves ordinary apostrophes alone', () => {
      expect(castValue("'quoted'", 'text', true)).toEqual({ ok: true, value: "'quoted'" });
      expect(castValue("it's", 'text', true)).toEqual({ ok: true, value: "it's" });
      expect(castValue("'", 'text', true)).toEqual({ ok: true, value: "'" });
    });
    it('keeps the apostrophe when the option is off', () => {
      expect(castValue("'=x", 'text', true, { stripFormulaGuard: false })).toEqual({ ok: true, value: "'=x" });
    });
  });

  it('sends jsonb as validated text so arrays are not turned into Postgres arrays', () => {
    expect(castValue('[1,2]', 'jsonb', true)).toEqual({ ok: true, value: '[1,2]' });
    expect(castValue('{bad', 'jsonb', true).ok).toBe(false);
  });
});

describe('type-inferrer — values that must arrive unchanged', () => {
  const type = (...values: unknown[]) => inferColumnType(values).type;

  it('keeps codes as text: a number would lose the zero, the plus or the spaces', () => {
    expect(type('01234', '34000')).toBe('text');
    expect(type('+905321234567')).toBe('text');
    expect(type('532 123 45 67')).toBe('text');
    expect(type('4242 4242 4242 4242')).toBe('text');
    expect(type('0', '7', '12')).toBe('integer');
    expect(type('0.5', '-0.25')).toBe('numeric');
    expect(type('1 234', '12 345 678')).toBe('integer');
  });

  it('picks a type the values fit in', () => {
    expect(type('2147483647', '-2147483648')).toBe('integer');
    expect(type('5321234567')).toBe('bigint');
    expect(type('9223372036854775807')).toBe('bigint');
    expect(type('92233720368547758070')).toBe('numeric');
  });

  it('takes a uuid of any version', () => {
    const v7 = '01890a5d-ac96-774b-bcce-b302099a8057';
    expect(type(v7)).toBe('uuid');
    expect(castValue(v7, 'uuid', false)).toEqual({ ok: true, value: v7 });
  });

  it('writes very small and very large native numbers in digits', () => {
    expect(castValue(0.00000015, 'numeric', false)).toEqual({ ok: true, value: '0.00000015' });
    expect(castValue(-1.5e21, 'numeric', false)).toEqual({ ok: true, value: '-1500000000000000000000' });
  });

  it('never gives two columns one name', () => {
    expect(dedupeColumnNames(['a', 'a_1', 'a', 'a'])).toEqual(['a', 'a_1', 'a_2', 'a_3']);
    const long = 'x'.repeat(63);
    expect(dedupeColumnNames([long, long])[1]).toHaveLength(63);
  });
});
