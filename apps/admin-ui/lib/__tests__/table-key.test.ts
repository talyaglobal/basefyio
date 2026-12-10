import { describe, expect, it } from 'vitest';
import { defaultTable, tableFromKey } from '@/lib/table-key';

describe('table editor keys', () => {
  it('splits a schema-qualified key so it is not sent as one table name', () => {
    expect(tableFromKey('storage.buckets')).toEqual({ schema: 'storage', name: 'buckets' });
    expect(tableFromKey('notes')).toEqual({ name: 'notes' });
  });

  it('opens a public table first and never a platform table', () => {
    const buckets = { schema: 'storage', name: 'buckets' };
    const users = { schema: 'auth', name: 'users' };
    const crm = { schema: 'crm', name: 'leads' };
    const notes = { schema: 'public', name: 'notes' };
    expect(defaultTable([buckets, users, crm, notes])).toBe(notes);
    expect(defaultTable([buckets, crm])).toBe(crm);
    expect(defaultTable([buckets, users])).toBeUndefined();
  });
});
