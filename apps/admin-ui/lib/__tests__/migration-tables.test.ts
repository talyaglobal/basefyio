import { describe, expect, it } from 'vitest';
import {
  checkState,
  cutReferences,
  externalReferences,
  groupTablesBySchema,
  selectionForApi,
  setMany,
  countOrSkipped,
  summarizeSelection,
  tableKey,
  withReferencedTables,
} from '../migration-tables';
import { clampPaneSize, nudgePaneSize } from '../migration-panes';
import type { SourceTableInfo } from '../types';

const t = (name: string, extra: Partial<SourceTableInfo> = {}): SourceTableInfo => ({
  schema: 'public',
  name,
  rows: null,
  indexes: null,
  primaryKey: true,
  uniques: null,
  references: [],
  ...extra,
});

const TABLES = [
  t('users', { rows: 10, indexes: 2 }),
  t('orders', { rows: 100, indexes: 3, references: ['public.users', 'auth.users'] }),
  t('order_items', { rows: null, indexes: 1, references: ['public.orders'] }),
  t('audit', { schema: 'internal', rows: 5, indexes: 0 }),
];
const all = () => new Set(TABLES.map(tableKey));

describe('grouping and filtering', () => {
  it('groups by schema and filters by name', () => {
    expect(groupTablesBySchema(TABLES).map((g) => [g.schema, g.tables.length])).toEqual([
      ['public', 3],
      ['internal', 1],
    ]);
    expect(groupTablesBySchema(TABLES, 'ORDER').flatMap((g) => g.tables.map((x) => x.name))).toEqual(['orders', 'order_items']);
  });

  it('reports all, some or none for a select-all box', () => {
    const keys = ['public.users', 'public.orders'];
    expect(checkState(keys, new Set(keys))).toBe('all');
    expect(checkState(keys, new Set(['public.users']))).toBe('some');
    expect(checkState(keys, new Set())).toBe('none');
    expect(checkState([], new Set(['x']))).toBe('none');
  });

  it('turns many on or off together without touching the rest', () => {
    const next = setMany(new Set(['a', 'b']), ['b', 'c'], false);
    expect([...next]).toEqual(['a']);
    expect([...setMany(next, ['c'], true)]).toEqual(['a', 'c']);
  });
});

describe('references', () => {
  it('finds keys cut by the pick, and keys to tables outside the list', () => {
    const picked = new Set(['public.order_items', 'public.orders']);
    expect(cutReferences(TABLES, picked)).toEqual([{ from: 'public.orders', to: 'public.users' }]);
    expect(externalReferences(TABLES, picked)).toEqual([{ from: 'public.orders', to: 'auth.users' }]);
  });

  it('adds every referenced table, through chains', () => {
    expect([...withReferencedTables(TABLES, new Set(['public.order_items']))].sort()).toEqual([
      'public.order_items',
      'public.orders',
      'public.users',
    ]);
  });
});

describe('summarizeSelection', () => {
  it('counts tables, known rows, indexes and keys between picked tables', () => {
    expect(summarizeSelection(TABLES, new Set(['public.users', 'public.orders', 'public.order_items']))).toEqual({
      tables: 3,
      rows: 110,
      rowsUnknown: 1,
      indexes: 6,
      foreignKeys: 2,
      primaryKeys: 3,
      bytes: 0,
      bytesUnknown: 3,
    });
  });

  it('leaves indexes unknown when the listing has none (API only)', () => {
    expect(summarizeSelection([t('a'), t('b', { indexes: 1 })], new Set(['public.a', 'public.b'])).indexes).toBeNull();
  });

  it('says skipped instead of a count for what the person chose not to copy', () => {
    const picked = new Set(['public.users', 'public.orders', 'public.order_items']);
    const both = summarizeSelection(TABLES, picked, { indexes: true, foreignKeys: true });
    expect([both.indexes, both.foreignKeys]).toEqual([6, 2]);
    const noIndexes = summarizeSelection(TABLES, picked, { indexes: false, foreignKeys: true });
    expect([noIndexes.indexes, noIndexes.foreignKeys]).toEqual(['skipped', 2]);
    const noKeys = summarizeSelection(TABLES, picked, { indexes: true, foreignKeys: false });
    expect([noKeys.indexes, noKeys.foreignKeys]).toEqual([6, 'skipped']);
    const neither = summarizeSelection(TABLES, picked, { indexes: false, foreignKeys: false });
    expect([neither.indexes, neither.foreignKeys]).toEqual(['skipped', 'skipped']);
    expect(neither).toMatchObject({ tables: 3, rows: 110, primaryKeys: 3 });
  });
});

describe('countOrSkipped', () => {
  it('words a count or a skip', () => {
    expect(countOrSkipped(1, 'index', 'indexes')).toBe('1 index');
    expect(countOrSkipped(4, 'foreign key', 'foreign keys')).toBe('4 foreign keys');
    expect(countOrSkipped('skipped', 'index', 'indexes')).toBe('indexes skipped');
  });
});

describe('selectionForApi', () => {
  it('sends nothing when everything (or nothing listed) is picked, else the picked keys', () => {
    expect(selectionForApi(TABLES, all())).toBeUndefined();
    expect(selectionForApi([], new Set())).toBeUndefined();
    expect(selectionForApi(TABLES, new Set(['public.orders', 'public.users']))).toEqual(['public.users', 'public.orders']);
    expect(selectionForApi(TABLES, new Set())).toEqual([]);
  });
});

describe('pane sizes', () => {
  it('clamps and steps with the keyboard', () => {
    expect(clampPaneSize(10, 28, 72)).toBe(28);
    expect(clampPaneSize(NaN, 28, 72)).toBe(28);
    const opts = { step: 2, min: 28, max: 72, reset: 50, decrease: 'ArrowLeft', increase: 'ArrowRight' };
    expect(nudgePaneSize('ArrowLeft', 50, opts)).toBe(48);
    expect(nudgePaneSize('ArrowRight', 71, opts)).toBe(72);
    expect(nudgePaneSize('Home', 30, opts)).toBe(50);
    expect(nudgePaneSize('End', 30, opts)).toBe(72);
    expect(nudgePaneSize('a', 30, opts)).toBeNull();
  });
});
