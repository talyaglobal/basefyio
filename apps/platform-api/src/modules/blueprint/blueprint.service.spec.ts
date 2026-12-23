import { BadRequestException } from '@nestjs/common';
import { BlueprintService, importSummary, rowsForTable, sanitizeDataModel, sourceRowCount } from './blueprint.service';

const col = (name: string, type = 'text') => ({ name, originalName: name, type, nullable: true, sampleValues: [] });
const model = (tables: unknown) => ({ tables }) as never;

describe('sanitizeDataModel', () => {
  it('generates once when two requests come together', async () => {
    const createRelationalTable = jest.fn();
    const prisma = {
      blueprint: {
        findUnique: async () => ({ id: 'b', teamId: 't', projectId: 'p', status: 'APPROVED', dataModel: { tables: [{ name: 'x', label: 'x', columns: [] }] } }),
        update: jest.fn(),
        updateMany: jest.fn(async () => ({ count: 0 })),
      },
      teamMember: { findUnique: async () => ({ id: 'm' }) },
    };
    const svc = new BlueprintService(prisma as never, { createRelationalTable } as never);
    await expect(svc.generate('b', undefined, 'u')).rejects.toMatchObject({ status: 409 });
    expect(prisma.blueprint.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'b', status: 'APPROVED' } }));
    expect(createRelationalTable).not.toHaveBeenCalled();
    expect(prisma.blueprint.update).not.toHaveBeenCalled();
  });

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
  it('refuses a link to a column that is gone instead of dropping it silently', () => {
    expect(() => sanitizeDataModel({ tables: tables('buyer'), relations: [rel] } as never)).toThrow(/no column "orders.customer_id"/);
  });
  it('accepts the generated id as a target for a uuid column only', () => {
    const toId = { ...rel, toColumn: 'id' };
    const dm = (type: string) =>
      ({ tables: [tables()[0], { name: 'orders', columns: [col('customer_id', type)] }], relations: [toId] }) as never;
    expect(sanitizeDataModel(dm('uuid')).relations).toEqual([toId]);
    expect(() => sanitizeDataModel(dm('text'))).toThrow(/types do not match \(text and uuid\)/);
  });
  it('refuses two links on one column, a link to itself and a list that is not one', () => {
    const at = (relations: unknown) => () => sanitizeDataModel({ tables: tables(), relations } as never);
    expect(at([rel, rel])).toThrow(/more than one link/);
    expect(at([{ ...rel, toTable: 'orders' }])).toThrow(/cannot link to itself/);
    expect(at('x')).toThrow(BadRequestException);
  });
  it('lets an integer column point at a bigint one', () => {
    const dm = { tables: [{ name: 'a', columns: [col('k', 'bigint')] }, { name: 'b', columns: [col('a_k', 'integer')] }],
      relations: [{ fromTable: 'b', fromColumn: 'a_k', toTable: 'a', toColumn: 'k' }] };
    expect(sanitizeDataModel(dm as never).relations).toHaveLength(1);
  });
});

describe('primary key in an edited model (#111)', () => {
  const one = (primaryKey: unknown, columns: unknown[]) => sanitizeDataModel(model([{ name: 't', primaryKey, columns }])).tables[0];
  it('keeps the chosen column and makes it required', () => {
    const t = one('code', [col('code'), col('note')]);
    expect(t.primaryKey).toBe('code');
    expect(t.columns.map((c) => c.nullable)).toEqual([false, true]);
  });
  it('treats "id" as the generated key unless the table has its own id column', () => {
    expect(one('id', [col('note')])).not.toHaveProperty('primaryKey');
    expect(one('id', [col('id', 'integer')]).primaryKey).toBe('id');
  });
  it('refuses a missing column, a jsonb column and an own id next to the generated one', () => {
    expect(() => one('nope', [col('a')])).toThrow(/not a column/);
    expect(() => one('a', [col('a', 'jsonb')])).toThrow(/cannot be the primary key/);
    expect(() => one(undefined, [col('id')])).toThrow(/added automatically/);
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
      blueprint: { findUnique: async () => bp, update: async (a: any) => (updates.push(a.data), bp), updateMany: async () => ({ count: 1 }) },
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

describe('generate with keys and links (#111)', () => {
  it('passes the key on and records only the links that were really added', async () => {
    const link = (fromColumn: string) => ({ fromTable: 'orders', fromColumn, toTable: 'clients', toColumn: 'code' });
    const bp = {
      id: 'b', teamId: 't', projectId: 'p', status: 'APPROVED', generatedDataModel: null,
      dataModel: {
        tables: [
          { name: 'clients', label: 'clients', columns: [col('code')], primaryKey: 'code' },
          { name: 'orders', label: 'orders', columns: [col('client'), col('payer')] },
        ],
        relations: [link('client'), link('payer')],
      },
    };
    const updates: any[] = [];
    const prisma = {
      blueprint: { findUnique: async () => bp, update: async (a: any) => (updates.push(a.data), bp), updateMany: async () => ({ count: 1 }) },
      teamMember: { findUnique: async () => ({ id: 'm' }) },
    };
    const createRelationalTable = jest.fn(async () => ({ created: true }));
    const populateGeneratedTables = jest.fn(async () => ({ inserted: {}, linked: [link('client')], notes: ['Link failed'] }));
    const svc = new BlueprintService(prisma as never, { createRelationalTable, populateGeneratedTables } as never);
    const res = await svc.generate('b', undefined, 'u');
    expect((createRelationalTable.mock.calls as unknown[][]).map((c) => c[4])).toEqual(['code', undefined]);
    expect(updates.at(-1).generatedDataModel.relations).toEqual([link('client')]);
    expect(res.pendingChanges).toBe(true);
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

describe('a Generate that was cut off or failed', () => {
  const NOW = new Date('2026-12-23T10:00:00Z').getTime();
  beforeEach(() => jest.spyOn(Date, 'now').mockReturnValue(NOW));
  afterEach(() => jest.restoreAllMocks());

  const make = (status: string, minutesAgo: number) => {
    const updatedAt = new Date(NOW - minutesAgo * 60_000);
    const prisma = {
      blueprint: {
        findUnique: async () => ({
          id: 'b', teamId: 't', projectId: 'p', name: 'App', status, updatedAt,
          dataModel: { tables: [{ name: 'x', label: 'x', columns: [col('a')] }] },
        }),
        update: jest.fn(async () => ({})),
        updateMany: jest.fn(async () => ({ count: 1 })),
        delete: jest.fn(),
      },
      teamMember: { findUnique: async () => ({ id: 'm' }) },
    };
    const createRelationalTable = jest.fn(async () => ({ created: true }));
    return { prisma, createRelationalTable, svc: new BlueprintService(prisma as never, { createRelationalTable } as never) };
  };

  it('reads as failed once it has run for half an hour, and can be started again', async () => {
    const { prisma, svc, createRelationalTable } = make('GENERATING', 31);
    expect((await svc.get('b', 'u')).status).toBe('FAILED');
    expect(prisma.blueprint.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: 'b', status: 'GENERATING' }), data: { status: 'FAILED' } }),
    );
    expect(await svc.generate('b', undefined, 'u')).toMatchObject({ status: 'GENERATED', created: 1 });
    expect(createRelationalTable).toHaveBeenCalledTimes(1);
  });

  it('leaves a running one alone and refuses every change meanwhile', async () => {
    const { prisma, svc } = make('GENERATING', 5);
    expect((await svc.get('b', 'u')).status).toBe('GENERATING');
    const app = { name: 'App', tables: [] } as never;
    await expect(svc.approve('b', app, 'u')).rejects.toThrow('being generated');
    await expect(svc.generate('b', undefined, 'u')).rejects.toThrow('being generated');
    await expect(svc.resync('b', { sheets: [] }, 'u')).rejects.toThrow('being generated');
    await expect(svc.remove('b', 'u')).rejects.toThrow('being generated');
    expect(prisma.blueprint.updateMany).not.toHaveBeenCalled();
    expect(prisma.blueprint.delete).not.toHaveBeenCalled();
  });

  it('can be started again after it failed, but a draft still needs approval', async () => {
    expect(await make('FAILED', 1).svc.generate('b', undefined, 'u')).toMatchObject({ status: 'GENERATED' });
    await expect(make('DRAFT', 1).svc.generate('b', undefined, 'u')).rejects.toThrow('must be approved');
  });
});
