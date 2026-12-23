import { describe, expect, it } from 'vitest';
import { followSelection, itemToOpen } from '../grid-selection';

const byId = (r: Record<string, unknown>) => ({ id: r.id });
const rows = (...ids: number[]) => ids.map((id) => ({ id, name: `n${id}` }));

describe('followSelection', () => {
  it('moves the ticks with their rows when a row is inserted above', () => {
    expect([...followSelection(new Set([0, 2]), rows(1, 2, 3), rows(9, 1, 2, 3), byId)]).toEqual([1, 3]);
  });

  it('drops the tick of a row that has gone, never passing it to the row in its place', () => {
    expect([...followSelection(new Set([1]), rows(1, 2, 3), rows(1, 3), byId)]).toEqual([]);
  });

  it('keeps the tick of a row whose other values changed, and ignores a position that never existed', () => {
    expect([...followSelection(new Set([0, 7]), rows(1, 2), [{ id: 1, name: 'new' }, { id: 2 }], byId)]).toEqual([0]);
    expect(followSelection(new Set(), rows(1), rows(1), byId).size).toBe(0);
  });
});

describe('itemToOpen', () => {
  const base = { deepLink: null, current: null, remembered: null, first: 'sql:a' };
  it('stays on the open table when another browser tab remembered a different one', () => {
    expect(itemToOpen({ ...base, current: 'sql:b', remembered: 'sql:c' })).toBe('sql:b');
  });
  it('restores on the first load, follows a link, and falls back to the first table', () => {
    expect(itemToOpen({ ...base, remembered: 'sql:c' })).toBe('sql:c');
    expect(itemToOpen({ ...base, deepLink: 'sql:d', current: 'sql:b' })).toBe('sql:d');
    expect(itemToOpen(base)).toBe('sql:a');
  });
});
