import { BadRequestException } from '@nestjs/common';
import { BlueprintService, importSummary, rowsForTable, sanitizeDataModel, sourceRowCount } from './blueprint.service';

const col = (name: string, type = 'text') => ({ name, originalName: name, type, nullable: true, sampleValues: [] });
const model = (tables: unknown) => ({ tables }) as never;

describe('sanitizeDataModel', () => {
  it('accepts edited names and types and drops unknown fields', () => {
    const dm = sanitizeDataModel(model([{ name: 'clients', label: 'Müşteriler', evil: 1, columns: [col('full_name'), col('total', 'numeric')] }]));
    expect(dm.tables[0]).toEqual({
      name: 'clients',
      label: 'Müşteriler',
      columns: [
        { name: 'full_name', originalName: 'full_name', type: 'text', nullable: true, sampleValues: [] },
        { name: 'total', originalName: 'total', type: 'numeric', nullable: true, sampleValues: [] },
      ],
    });
  });

  it.each([
    ['an injected table name', [{ name: 'a"; drop table x;--', columns: [col('c')] }]],
    ['a duplicate table', [{ name: 't', columns: [col('c')] }, { name: 't', columns: [col('c')] }]],
    ['a duplicate column', [{ name: 't', columns: [col('c'), col('c')] }]],
    ['a system column name', [{ name: 't', columns: [col('created_at')] }]],
    ['an unknown type', [{ name: 't', columns: [col('c', 'money; drop')] }]],
    ['no columns', [{ name: 't', columns: [] }]],
  ])('rejects %s', (_label, tables) => {
    expect(() => sanitizeDataModel(model(tables))).toThrow(BadRequestException);
  });
});

describe('relations in an edited model', () => {
  const rel = { fromTable: 'orders', fromColumn: 'customer_id', toTable: 'customers', toColumn: 'customer_id' };
  const tables = (renamed = 'customer_id') => [
    { name: 'customers', columns: [col('customer_id')] },
    { name: 'orders', columns: [col(renamed)] },
  ];
  it('keeps a link whose columns still exist', () => {
    expect(sanitizeDataModel({ tables: tables(), relations: [rel] } as never).relations).toEqual([rel]);
  });
  it('drops a link when a column was renamed', () => {
    expect(sanitizeDataModel({ tables: tables('buyer'), relations: [rel] } as never).relations).toBeUndefined();
  });
});

describe('rowsForTable', () => {
  it('casts rows to the column types and counts rows that do not fit', () => {
    const table = {
      name: 't',
      label: 'T',
      columns: [
        { name: 'n', originalName: 'N', type: 'integer', nullable: false, sampleValues: [] },
        { name: 'when', originalName: 'When', type: 'date', nullable: true, sampleValues: [] },
      ],
    } as never;
    const sheet = { name: 'T', headers: ['N', 'When'], rows: [['1', '2026-01-02'], ['x', null], ['3', null]] };
    const r = rowsForTable(table, sheet);
    expect(r.columns).toEqual(['n', 'when']);
    expect(r.rows).toEqual([[1, '2026-01-02'], [3, null]]);
    expect(r.skipped).toBe(1);
  });

  // #112 reopened: a scoreboard sheet with two "Score" columns and blank headers
  // imported 0 rows, because every column under a repeated header read the first one.
  it('reads each repeated or blank header from its own column', () => {
    const table = {
      name: 'scores',
      label: 'Scores',
      columns: [
        { name: 'column_0', originalName: '', type: 'text', nullable: true, sampleValues: [] },
        { name: 'score', originalName: 'Score', type: 'text', nullable: true, sampleValues: [] },
        { name: 'score_2', originalName: 'Score', type: 'integer', nullable: false, sampleValues: [] },
        { name: 'column_3', originalName: '', type: 'integer', nullable: true, sampleValues: [] },
      ],
    } as never;
    const sheet = {
      name: 'Scores',
      headers: ['', 'Score', 'Score', ''],
      rows: [['Auth', 'good', '9', '1'], ['Storage', 'fair', '7', '2']],
    };
    const r = rowsForTable(table, sheet);
    expect(r.columns).toEqual(['column_0', 'score', 'score_2', 'column_3']);
    expect(r.skipped).toBe(0);
    expect(r.rows).toEqual([['Auth', 'good', 9, 1], ['Storage', 'fair', 7, 2]]);
  });

  it('matches a header that differs only by surrounding spaces, and leaves unknown columns out', () => {
    const table = {
      name: 't',
      label: 'T',
      columns: [
        { name: 'name', originalName: 'Name ', type: 'text', nullable: true, sampleValues: [] },
        { name: 'gone', originalName: 'Gone', type: 'text', nullable: true, sampleValues: [] },
      ],
    } as never;
    const r = rowsForTable(table, { name: 'T', headers: ['Name'], rows: [['a'], ['b']] });
    expect(r.columns).toEqual(['name']);
    expect(r.rows).toEqual([['a'], ['b']]);
  });
});

describe('generate keeps the migration snapshot', () => {
  const tbl = (cols: string[]) => ({ name: 'clients', label: 'clients', columns: cols.map((c) => col(c)) });
  it('does not advance the snapshot for a table that already exists, so a column change stays plannable', async () => {
    const generatedBefore = { tables: [tbl(['name'])] };
    const bp = {
      id: 'b', teamId: 't', projectId: 'p', status: 'APPROVED',
      dataModel: { tables: [tbl(['name', 'phone'])] }, generatedDataModel: generatedBefore,
    };
    const updates: any[] = [];
    const prisma = {
      blueprint: { findUnique: async () => bp, update: async (a: any) => (updates.push(a.data), bp) },
      teamMember: { findUnique: async () => ({ id: 'm' }) },
    };
    const collections = { createRelationalTable: async () => ({ created: false, reason: 'exists' }) };
    const svc = new BlueprintService(prisma as never, collections as never);
    const res = await svc.generate('b', undefined, 'u');
    expect(res.skipped).toBe(1);
    expect(res.pendingChanges).toBe(true);
    expect(updates.at(-1).generatedDataModel.tables).toEqual(generatedBefore.tables);
  });
});

describe('list without a team id (#621)', () => {
  it('answers 400 with a clear message, not a 500', async () => {
    const prisma = { teamMember: { findUnique: jest.fn() }, blueprint: { findMany: jest.fn() } };
    const svc = new BlueprintService(prisma as never, {} as never);
    await expect(svc.list(undefined as never, 'u')).rejects.toThrow(/teamId query parameter is required/);
    await expect(svc.list(undefined as never, 'u')).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.teamMember.findUnique).not.toHaveBeenCalled();
  });

  it('returns an empty array for a team without blueprints', async () => {
    const prisma = {
      teamMember: { findUnique: async () => ({ id: 'm' }) },
      blueprint: { findMany: async () => [] },
    };
    const svc = new BlueprintService(prisma as never, {} as never);
    await expect(svc.list('t1', 'u')).resolves.toEqual([]);
  });
});

describe('importSummary (#611)', () => {
  it('names the rows that were not imported', () => {
    expect(importSummary('big', 20000, 25000)).toBe('big: 20000 of 25000 row(s) imported, 5000 not imported');
  });
  it('is short when every row landed', () => {
    expect(importSummary('big', 10, 10)).toBe('big: 10 of 10 row(s) imported');
  });
});

describe('sourceRowCount (#628)', () => {
  const sheet = (rows: number, totalRows?: number) => ({
    name: 's',
    headers: ['a'],
    rows: Array.from({ length: rows }, () => ['x']),
    ...(totalRows === undefined ? {} : { totalRows }),
  });
  it('uses the real row count of the file when the sheet was cut', () => {
    expect(sourceRowCount(sheet(3, 25))).toBe(25);
    expect(importSummary('qa3_25k', 20000, sourceRowCount(sheet(3, 25000)))).toContain('imported, 5000 not imported');
  });
  it('falls back to the rows sent, and ignores a total that is not larger or not a number', () => {
    expect(sourceRowCount(sheet(5))).toBe(5);
    expect(sourceRowCount(sheet(5, 2))).toBe(5);
    expect(sourceRowCount({ ...sheet(5), totalRows: 'x' as never })).toBe(5);
  });
});
