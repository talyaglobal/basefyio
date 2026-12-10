import { describe, expect, it } from 'vitest';
import { columnWidth } from '@/lib/column-widths';
import { clampCell, nextCell } from '@/lib/grid-keys';

describe('grid keyboard navigation', () => {
  it('moves by arrows and stops at the edges', () => {
    expect(nextCell('ArrowRight', { row: 0, col: 0 }, 3, 4)).toEqual({ row: 0, col: 1 });
    expect(nextCell('ArrowUp', { row: 0, col: 2 }, 3, 4)).toEqual({ row: 0, col: 2 });
    expect(nextCell('ArrowDown', { row: 2, col: 2 }, 3, 4)).toEqual({ row: 2, col: 2 });
  });

  it('jumps with Home and End', () => {
    expect(nextCell('End', { row: 1, col: 0 }, 3, 4)).toEqual({ row: 1, col: 3 });
    expect(nextCell('Home', { row: 1, col: 3 }, 3, 4, true)).toEqual({ row: 0, col: 0 });
  });

  it('leaves other keys alone, including Tab', () => {
    expect(nextCell('Tab', { row: 0, col: 0 }, 3, 4)).toBeNull();
  });

  it('clamps a cell that no longer exists', () => {
    expect(clampCell({ row: 9, col: 9 }, 2, 3)).toEqual({ row: 1, col: 2 });
  });
});

describe('columnWidth', () => {
  it('depends on name and type only, within bounds', () => {
    expect(columnWidth('ok', 'boolean')).toBeLessThan(columnWidth('title', 'text'));
    expect(columnWidth('a_rather_long_column_name', 'boolean')).toBeGreaterThan(columnWidth('ok', 'boolean'));
    expect(columnWidth('x'.repeat(63), 'text')).toBe(360);
  });
});
