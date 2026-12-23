import { carryOverKeys, buildDataModel, detectDomain, buildApplicationModel } from './blueprint-builder';

describe('blueprint-builder', () => {
  it('keeps a source column that collides with a system column under a new name, with a warning', () => {
    const dm = buildDataModel({
      teamId: 't',
      sheets: [
        {
          name: 'Customers',
          headers: ['id', 'name', 'email', 'created_at'],
          rows: [[1, 'Acme', 'a@b.com', '2020-01-01']],
        },
      ],
    });
    expect(dm.tables).toHaveLength(1);
    const cols = dm.tables[0].columns.map((c) => c.name);
    expect(cols).toEqual(['source_id', 'name', 'email', 'source_created_at']);
    expect(dm.warnings).toHaveLength(2);
    expect(dm.warnings![1]).toContain('source_created_at');
  });

  it('reads Turkish decimals and dates as numbers and dates, and folds Turkish letters', () => {
    const dm = buildDataModel({
      teamId: 't',
      sheets: [
        {
          name: 'musteriler',
          headers: ['Müşteri Adı', 'Şehir', 'Tutar', 'Kayıt Tarihi'],
          rows: [
            ['Ayşe', 'İzmir', '12,50', '01.02.2026'],
            ['Can', 'Ankara', '7,25', '15.03.2026'],
          ],
        },
      ],
    });
    const byName = Object.fromEntries(dm.tables[0].columns.map((c) => [c.name, c.type]));
    expect(byName).toEqual({
      musteri_adi: 'text',
      sehir: 'text',
      tutar: 'numeric',
      kayit_tarihi: 'date',
    });
    expect(dm.warnings).toBeUndefined();
  });

  it('detects the orders domain from sheet/column names', () => {
    const dm = buildDataModel({
      teamId: 't',
      sheets: [{ name: 'Orders', headers: ['order_no', 'amount'], rows: [['1', '5']] }],
    });
    expect(detectDomain(dm)).toBe('orders');
  });

  it('builds an application model with roles and per-table navigation', () => {
    const dm = buildDataModel({
      teamId: 't',
      sheets: [{ name: 'Products', headers: ['title', 'price'], rows: [['x', '1']] }],
    });
    const app = buildApplicationModel(dm, detectDomain(dm));
    expect(app.roles.map((r) => r.name)).toEqual(['Admin', 'Member']);
    expect(app.navigation.length).toBe(dm.tables.length);
    expect(app.tables).toEqual(dm.tables.map((t) => t.name));
  });

  it('links orders.customer_id to the customers table that has the same column', () => {
    const dm = buildDataModel({
      teamId: 't',
      sheets: [
        { name: 'customers', headers: ['customer_id', 'name'], rows: [[1, 'Acme'], [2, 'Bolt']] },
        { name: 'orders', headers: ['order_id', 'customer_id'], rows: [[10, 1], [11, 2]] },
      ],
    });
    expect(dm.relations).toEqual([
      { fromTable: 'orders', fromColumn: 'customer_id', toTable: 'customers', toColumn: 'customer_id' },
    ]);
  });

  // #112: the customers sheet keys its rows with "id" (kept as source_id), orders point at it.
  it("links orders.customer_id to the customers sheet's own id column", () => {
    const dm = buildDataModel({
      teamId: 't',
      sheets: [
        { name: 'Customers', headers: ['id', 'name'], rows: [[1, 'Acme'], [2, 'Bolt']] },
        { name: 'Orders', headers: ['id', 'customer_id', 'total'], rows: [[10, 1, 5], [11, 2, 7]] },
      ],
    });
    expect(dm.relations).toEqual([
      { fromTable: 'orders', fromColumn: 'customer_id', toTable: 'customers', toColumn: 'source_id' },
    ]);
  });

  it('prefers a same-named column and never links on a type mismatch', () => {
    const dm = buildDataModel({
      teamId: 't',
      sheets: [
        { name: 'customers', headers: ['id', 'customer_id'], rows: [[1, 'c-1']] },
        { name: 'orders', headers: ['customer_id'], rows: [['c-1']] },
        { name: 'shops', headers: ['id'], rows: [['north']] },
        { name: 'visits', headers: ['shop_id'], rows: [[3]] },
      ],
    });
    expect(dm.relations).toEqual([
      { fromTable: 'orders', fromColumn: 'customer_id', toTable: 'customers', toColumn: 'customer_id' },
    ]);
  });

  it('adds no link when no table matches the column prefix', () => {
    const dm = buildDataModel({
      teamId: 't',
      sheets: [
        { name: 'products', headers: ['sku', 'name'], rows: [['a', 'x']] },
        { name: 'orders', headers: ['order_id', 'customer_id'], rows: [[10, 1]] },
      ],
    });
    expect(dm.relations).toBeUndefined();
  });
});

describe('carryOverKeys (#111)', () => {
  const file = (extra: string[] = []) =>
    buildDataModel({
      teamId: 't',
      sheets: [
        { name: 'customers', headers: ['id', 'name'], rows: [[1, 'Acme']] },
        { name: 'orders', headers: ['customer_id', 'total', ...extra], rows: [[1, 5, ...extra.map(() => 1)]] },
      ],
    });
  const link = { fromTable: 'orders', fromColumn: 'customer_id', toTable: 'customers', toColumn: 'source_id' };

  it('keeps a key that was renamed by hand, and the link to it', () => {
    const edited = file();
    edited.tables[0].columns[0].name = 'id';
    edited.tables[0].primaryKey = 'id';
    edited.relations = [{ ...link, toColumn: 'id' }];
    const next = carryOverKeys(edited, file());
    expect(next.tables[0].primaryKey).toBe('id');
    expect(next.tables[0].columns[0]).toMatchObject({ name: 'id', nullable: false });
    expect(next.relations).toEqual([{ ...link, toColumn: 'id' }]);
  });

  it('does not bring back a removed link, and still finds the one of a new column', () => {
    const edited = file();
    expect(edited.relations).toEqual([link]);
    delete edited.relations;
    expect(carryOverKeys(edited, file()).relations).toBeUndefined();
    edited.tables[1].columns = edited.tables[1].columns.filter((c) => c.name !== 'customer_id');
    expect(carryOverKeys(edited, file()).relations).toEqual([link]);
  });

  it('drops the key and the link when their column left the file', () => {
    const edited = file(['code']);
    edited.tables[1].primaryKey = 'code';
    const next = carryOverKeys(edited, file());
    expect(next.tables[1].primaryKey).toBeUndefined();
    expect(next.relations).toEqual([link]);
  });
});
