import { describe, expect, it } from 'vitest';
import { userTableSnapshot } from './user-tables';

describe('userTableSnapshot', () => {
  it('counts nothing in a new project that holds only platform tables', () => {
    expect(
      userTableSnapshot([
        { schema: 'storage', rowCount: 0 },
        { schema: 'storage', rowCount: 0 },
      ]),
    ).toEqual({ count: 0, rows: 0 });
  });

  it('leaves platform tables and their rows out', () => {
    expect(
      userTableSnapshot([
        { schema: 'public', rowCount: 2 },
        { schema: 'sales', rowCount: '3' },
        { schema: 'auth', rowCount: 10 },
        { schema: 'storage', rowCount: 4 },
      ]),
    ).toEqual({ count: 2, rows: 5 });
  });
});
