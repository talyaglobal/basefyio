import { createTranslator } from 'next-intl';
import { describe, expect, it } from 'vitest';
import type { DataModel } from '../types';
import {
  addColumn, editColumn, fromDraft, linkOptions, removeColumn, renameTable, setPrimaryKey, toDraft,
} from '../blueprint-draft';
import blueprints from '../../messages/en/blueprints.json';

const t = createTranslator({ locale: 'en', messages: { blueprints }, namespace: 'blueprints' });

const col = (name: string, type = 'text') => ({ name, originalName: name, type, nullable: true, sampleValues: [] });
const model = (): DataModel => ({
  tables: [
    { name: 'customers', label: 'Customers', columns: [col('code'), col('name')], primaryKey: 'code' },
    { name: 'orders', label: 'Orders', columns: [col('customer_code'), col('ref', 'uuid')] },
  ],
  relations: [{ fromTable: 'orders', fromColumn: 'customer_code', toTable: 'customers', toColumn: 'code' }],
  warnings: ['note'],
});

describe('blueprint draft (#111)', () => {
  it('is the same model when nothing was edited', () => {
    expect(fromDraft(toDraft(model()))).toEqual(model());
    const toId = { ...model(), relations: [{ fromTable: 'orders', fromColumn: 'ref', toTable: 'orders', toColumn: 'id' }] };
    expect(fromDraft(toDraft(toId))).toEqual(toId);
  });

  it('keeps the key and the link on their column through renames, also past a name in use', () => {
    let d = toDraft(model());
    d = renameTable(d, 't0', 'orders');
    d = renameTable(d, 't0', 'orders_clients');
    d = editColumn(d, 't0', 't0c0', { name: 'name' });
    d = editColumn(d, 't0', 't0c0', { name: 'client_no' });
    const out = fromDraft(d);
    expect(out.tables[0]).toMatchObject({ name: 'orders_clients', primaryKey: 'client_no' });
    expect(out.relations).toEqual([
      { fromTable: 'orders', fromColumn: 'customer_code', toTable: 'orders_clients', toColumn: 'client_no' },
    ]);
  });

  it('adds a column with a free name and ties it to a header of its final name', () => {
    let d = addColumn(addColumn(toDraft(model()), 't0'), 't0');
    expect(d.tables[0].columns.map((c) => c.name)).toEqual(['code', 'name', 'column_3', 'column_4']);
    d = editColumn(d, 't0', d.tables[0].columns[2].key, { name: 'email' });
    expect(fromDraft(d).tables[0].columns[2]).toEqual({ ...col('email') });
  });

  it('removing the key column brings the generated id back and drops the links to it', () => {
    const out = fromDraft(removeColumn(toDraft(model()), 't0', 't0c0'));
    expect(out.tables[0]).not.toHaveProperty('primaryKey');
    expect(out.relations).toBeUndefined();
  });

  it('choosing a key makes it required and drops links to the generated id', () => {
    let d = editColumn(toDraft(model()), 't0', 't0c1', { type: 'uuid', link: 't1:id' });
    d = setPrimaryKey(d, 't1', 't1c1');
    const out = fromDraft(d);
    expect(out.tables[1].primaryKey).toBe('ref');
    expect(out.tables[1].columns[1].nullable).toBe(false);
    expect(out.relations).toHaveLength(1);
  });

  it('offers matching columns only, keys first, and still shows a link whose type stopped matching', () => {
    let d = toDraft(model());
    expect(linkOptions(d, d.tables[1].columns[0], t).map((o) => o.label)).toEqual(['customers.code', 'customers.name']);
    expect(linkOptions(d, d.tables[1].columns[1], t).map((o) => o.label)).toEqual(['orders.id (generated)']);
    d = editColumn(d, 't1', 't1c0', { type: 'integer' });
    expect(linkOptions(d, d.tables[1].columns[0], t)).toEqual([{ value: 't0c0', label: 'customers.code (type is text)' }]);
  });
});
