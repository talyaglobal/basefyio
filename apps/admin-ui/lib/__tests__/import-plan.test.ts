import { describe, expect, it } from 'vitest';
import { buildColumnLookup, matchColumn, targetName, validatePlan, type ExistingColumn, type MappingRow } from '../import-plan';
import { createTranslator } from 'next-intl';
import importData from '../../messages/en/importData.json';

const t = createTranslator({ locale: 'en', messages: { importData }, namespace: 'importData.plan' });

const column = (name: string, isPrimary = false): ExistingColumn => ({ name, type: 'text', nullable: true, isPrimary, defaultValue: null });
const row = (source: string, target: string): MappingRow => ({ source, target, type: 'text', nullable: true, include: true });
const plan = (over: Partial<Parameters<typeof validatePlan>[0]> = {}) =>
  validatePlan({
    targetMode: 'existing',
    tableName: 'Employés',
    mappings: [row('created', 'createdAt'), row('ad', 'Prénom Usuel')],
    existingColumns: [column('createdAt'), column('Prénom Usuel')],
    conflictMode: 'fail',
    conflictColumns: [],
    ...over,
  }, t);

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
    expect(targetName('Prénom Usuel', 'new')).toBe('prenom_usuel');
    expect(plan({ targetMode: 'new', tableName: 'employes', existingColumns: null })).toEqual([]);
    expect(plan({ targetMode: 'new', tableName: 'bad-name', existingColumns: null }).join(' ')).toContain('not a valid table name');
  });

  it('matches a file column with an existing one by its plain name, exact names first', () => {
    const cols = [column('Prénom Usuel'), column('prenom_usuel')];
    const inferred = (originalName: string, name: string) => ({ originalName, name }) as never;
    expect(matchColumn(buildColumnLookup(cols.slice(0, 1)), inferred('prenom_usuel', 'prenom_usuel'))?.name).toBe('Prénom Usuel');
    expect(matchColumn(buildColumnLookup(cols), inferred('prenom_usuel', 'prenom_usuel'))?.name).toBe('prenom_usuel');
  });
});
