import { describe, expect, it } from 'vitest';
import { createTableRlsState, mustEnableRlsAfterCreate } from '../create-table-rls';

describe('create table RLS choice', () => {
  it('locks the switch on when the project enables RLS on new tables', () => {
    expect(createTableRlsState(true, false)).toEqual({ checked: true, locked: true });
    expect(mustEnableRlsAfterCreate(true, true)).toBe(false);
  });

  it('follows the user when the project does not', () => {
    expect(createTableRlsState(false, true)).toEqual({ checked: true, locked: false });
    expect(createTableRlsState(undefined, false)).toEqual({ checked: false, locked: false });
    expect(mustEnableRlsAfterCreate(false, true)).toBe(true);
    expect(mustEnableRlsAfterCreate(undefined, false)).toBe(false);
  });
});
