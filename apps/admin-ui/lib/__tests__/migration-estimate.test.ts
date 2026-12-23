import { describe, expect, it } from 'vitest';
import { estimateCopySeconds, summarizeSelection, tableKey } from '../migration-tables';
import type { SourceTableInfo } from '../types';

const t = (name: string, rows: number | null, bytes?: number | null): SourceTableInfo => ({
  schema: 'public', name, rows, indexes: 1, primaryKey: true, uniques: 0, references: [], bytes,
});

describe('selection size and copy estimate', () => {
  it('sums the known sizes of the picked tables only', () => {
    const tables = [t('a', 10, 4 * 1024 * 1024), t('b', 5, 8 * 1024 * 1024), t('c', 1, 1)];
    const s = summarizeSelection(tables, new Set([tableKey(tables[0]), tableKey(tables[1])]));
    expect(s.bytes).toBe(12 * 1024 * 1024);
    expect(s.bytesUnknown).toBe(0);
  });

  it('counts picked tables whose size is unknown', () => {
    const tables = [t('a', 10, 100), t('b', 5)];
    const s = summarizeSelection(tables, new Set(tables.map(tableKey)));
    expect(s.bytesUnknown).toBe(1);
  });

  it('estimates from the size at about 4 MB per second plus a setup per table', () => {
    const tables = [t('a', 10, 40 * 1024 * 1024)];
    const s = summarizeSelection(tables, new Set(tables.map(tableKey)));
    expect(estimateCopySeconds(s)).toBe(10 + 2);
  });

  it('falls back to the row estimate when sizes are unknown, and to null when nothing is known', () => {
    const rowsOnly = summarizeSelection([t('a', 200_000)], new Set(['public.a']));
    expect(estimateCopySeconds(rowsOnly)).toBe(10 + 2);
    const unknown = summarizeSelection([t('a', null)], new Set(['public.a']));
    expect(estimateCopySeconds(unknown)).toBeNull();
  });
});
