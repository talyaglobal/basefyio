import { describe, expect, it } from 'vitest';
import { buildColumnLookup, matchColumn, targetName, validatePlan, type ExistingColumn, type MappingRow } from '../import-plan';

const column = (name: string, isPrimary = false): ExistingColumn => ({ name, type: 'text', nullable: true, isPrimary, defaultValue: null });
const row = (source: string, target: string): MappingRow => ({ source, target, type: 'text', nullable: true, include: true });
const plan = (over: Partial<Parameters<typeof validatePlan>[0]> = {}) =>
  validatePlan({
    targetMode: 'existing',
    tableName: 'Müşteriler',
    mappings: [row('created', 'createdAt'), row('ad', 'Müşteri Adı')],
    existingColumns: [column('createdAt'), column('Müşteri Adı')],
    conflictMode: 'fail',
    conflictColumns: [],
    ...over,
  });

describe('import plan: names', () => {
  it('takes the columns of an existing table as the table names them', () => {
    expect(plan()).toEqual([]);
    expect(targetName('createdAt', 'existing')).toBe('createdAt');
    expect(plan({ conflictMode: 'update', conflictColumns: ['createdAt'] })).toEqual([]);
  });

  it('a column that differs only in case is still another column', () => {
    expect(plan({ mappings: [row('created', 'createdat')] }).join(' ')).toContain('"createdat" does not exist');
  });

  it('a column the import creates gets a plain name', () => {
    expect(targetName('Müşteri Adı', 'new')).toBe('musteri_adi');
    expect(plan({ targetMode: 'new', tableName: 'musteriler', existingColumns: null })).toEqual([]);
    expect(plan({ targetMode: 'new', tableName: 'bad-name', existingColumns: null }).join(' ')).toContain('not a valid table name');
  });

  it('matches a file column with an existing one by its plain name, exact names first', () => {
    const cols = [column('Müşteri Adı'), column('musteri_adi')];
    const inferred = (originalName: string, name: string) => ({ originalName, name }) as never;
    expect(matchColumn(buildColumnLookup(cols.slice(0, 1)), inferred('musteri_adi', 'musteri_adi'))?.name).toBe('Müşteri Adı');
    expect(matchColumn(buildColumnLookup(cols), inferred('musteri_adi', 'musteri_adi'))?.name).toBe('musteri_adi');
  });
});
