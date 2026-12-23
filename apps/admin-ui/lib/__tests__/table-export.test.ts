import { expect, it, vi } from 'vitest';
import { collectTableRows } from '../table-export';

const table = (count: number, limit: number) =>
  vi.fn(async (page: number) => ({
    rows: Array.from({ length: Math.max(0, Math.min(limit, count - (page - 1) * limit)) }, (_, i) => ({ id: (page - 1) * limit + i })),
    fields: [{ name: 'id', dataTypeId: 23 }, { name: '_bf_ctid', dataTypeId: 27 }],
    limit,
  }));

it('reads to the last page, whatever size the server gives a page', async () => {
  const load = table(2_350, 100);
  const out = await collectTableRows(load);
  expect(out.rows.map((r) => r.id)).toEqual(Array.from({ length: 2_350 }, (_, i) => i));
  expect(out).toMatchObject({ fields: ['id'], truncated: false });
  expect(load).toHaveBeenCalledTimes(24);
});

it('ends when the last page is exactly full, and with an empty table', async () => {
  expect((await collectTableRows(table(200, 100))).rows).toHaveLength(200);
  expect(await collectTableRows(table(0, 100))).toEqual({ rows: [], fields: ['id'], truncated: false });
});

it('says so when there is more than the export holds', async () => {
  expect(await collectTableRows(table(301, 100), 300)).toMatchObject({ truncated: true, rows: { length: 300 } });
  expect(await collectTableRows(table(300, 100), 300)).toMatchObject({ truncated: false, rows: { length: 300 } });
});
