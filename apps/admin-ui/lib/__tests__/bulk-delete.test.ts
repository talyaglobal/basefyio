import { describe, expect, it, vi } from 'vitest';
import { deleteEach } from '@/lib/bulk-delete';

describe('deleting several rows', () => {
  it('counts what was deleted', async () => {
    expect(await deleteEach([1, 2, 3], async () => undefined)).toEqual({ deleted: 3, failed: 0, reason: null });
  });

  it('goes on after a refused row and keeps the first reason', async () => {
    const remove = vi.fn(async (n: number) => {
      if (n !== 2) throw new Error(`violates foreign key constraint ${n}`);
    });
    expect(await deleteEach([1, 2, 3], remove)).toEqual({
      deleted: 1,
      failed: 2,
      reason: new Error('violates foreign key constraint 1'),
    });
    expect(remove).toHaveBeenCalledTimes(3);
  });

  it('does not report a row that is already gone as a failure', async () => {
    const gone = async () => { throw new Error('Row not found'); };
    expect(await deleteEach([1], gone)).toEqual({ deleted: 0, failed: 0, reason: null });
  });
});
