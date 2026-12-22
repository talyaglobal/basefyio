import { csvFormulaGuardEnabled, neutraliseCsvFormula, restCsvFormulaGuardOn } from './formula-guard';
import { rowsToCsv } from '../../modules/projects/postgrest/compat';

/** #586: CSV formula injection. */

describe('neutraliseCsvFormula', () => {
  it.each([
    ['=HYPERLINK("http://evil","x")', `'=HYPERLINK("http://evil","x")`],
    ['+cmd', `'+cmd`],
    ['-1+1', `'-1+1`],
    ['@SUM(A1)', `'@SUM(A1)`],
    ['\tx', `'\tx`],
    ['\r=1', `'\r=1`],
    ['-', `'-`],
  ])('%j is prefixed', (input, out) => {
    expect(neutraliseCsvFormula(input)).toBe(out);
  });

  it.each(['-5', '+3', '-3.25', '+.5', '-1e5', '-2.5E-3', '0', '42', 'plain', 'a=b', '', ' =1'])(
    '%j is left alone',
    (input) => {
      expect(neutraliseCsvFormula(input)).toBe(input);
    },
  );
});

describe('restCsvFormulaGuardOn', () => {
  it('is on only for "on"', () => {
    expect(restCsvFormulaGuardOn('on')).toBe(true);
    expect(restCsvFormulaGuardOn(' ON ')).toBe(true);
    expect(restCsvFormulaGuardOn(undefined)).toBe(false);
    expect(restCsvFormulaGuardOn('off')).toBe(false);
    expect(restCsvFormulaGuardOn('')).toBe(false);
  });
});

describe('csvFormulaGuardEnabled (#622)', () => {
  it('is on only when the project stored true', () => {
    expect(csvFormulaGuardEnabled({ restCsvFormulaGuard: true })).toBe(true);
    for (const m of [null, undefined, {}, 'x', { restCsvFormulaGuard: 'true' }, { restCsvFormulaGuard: false }]) {
      expect(csvFormulaGuardEnabled(m)).toBe(false);
    }
  });
});

describe('rowsToCsv with the guard (REST Accept: text/csv)', () => {
  const rows = [
    { val: '=HYPERLINK(http://evil)', n: -5, s: '-5', b: true, j: { a: '=x' } },
    { val: '+cmd', n: 1.5, s: '-1+1', b: false, j: null },
    { val: '@SUM(A1)', n: 0, s: 'ok', b: null, j: [1] },
  ];

  it('neutralises text cells, never numbers, booleans or JSON', () => {
    expect(rowsToCsv(rows, { neutraliseFormulas: true }).split('\n')).toEqual([
      'val,n,s,b,j',
      `'=HYPERLINK(http://evil),-5,-5,true,"{""a"":""=x""}"`,
      `'+cmd,1.5,'-1+1,false,`,
      `'@SUM(A1),0,ok,,[1]`,
    ]);
  });

  it('a quoted cell keeps the prefix inside the quotes', () => {
    expect(rowsToCsv([{ v: '=1,2' }], { neutraliseFormulas: true })).toBe(`v\n"'=1,2"`);
  });

  it('off (the default) answers the raw values as before', () => {
    const prev = process.env.REST_CSV_FORMULA_GUARD;
    delete process.env.REST_CSV_FORMULA_GUARD;
    try {
      expect(rowsToCsv([{ v: '=1+1' }])).toBe('v\n=1+1');
      process.env.REST_CSV_FORMULA_GUARD = 'on';
      expect(rowsToCsv([{ v: '=1+1' }])).toBe(`v\n'=1+1`);
    } finally {
      if (prev === undefined) delete process.env.REST_CSV_FORMULA_GUARD;
      else process.env.REST_CSV_FORMULA_GUARD = prev;
    }
  });
});
