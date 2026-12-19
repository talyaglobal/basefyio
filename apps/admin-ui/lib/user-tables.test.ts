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

  it('counts only the own tables: a database with extension, hook and migration tables around 9 public ones (#29)', () => {
    const pub = Array.from({ length: 9 }, (_, i) => ({ schema: 'public', name: `t${i}`, rowCount: i === 0 ? 1560 : 0 }));
    expect(
      userTableSnapshot([
        ...pub,
        { schema: 'bf_hooks', name: 'outbox', rowCount: 3 },
        { schema: 'bf_hooks', name: 'paused', rowCount: 0 },
        { schema: 'supabase_migrations', name: 'schema_migrations', rowCount: 40 },
        { schema: 'nosql', name: 'notes', rowCount: 7 },
        { schema: 'public', name: 'spatial_ref_sys', rowCount: 8500 },
        { schema: 'topology', name: 'layer', rowCount: 0 },
      ]),
    ).toEqual({ count: 9, rows: 1560 });
  });

  it('keeps tables in schemas the customer created', () => {
    expect(userTableSnapshot([{ schema: 'sales', name: 'orders', rowCount: 2 }, { schema: 'pg_temp_3', name: 'x', rowCount: 9 }])).toEqual({ count: 1, rows: 2 });
  });
});
