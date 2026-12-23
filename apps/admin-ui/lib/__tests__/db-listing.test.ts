import { describe, expect, it } from 'vitest';
import { createTranslator } from 'next-intl';
import messages from '../../messages/en/database.json';
import { filterDbRows, roleAttributes } from '../db-listing';

const t = createTranslator({ locale: 'en', messages: { database: messages }, namespace: 'database.attributes' });

describe('filterDbRows', () => {
  const columns = [
    { schema: 'public', table: 'users', name: 'email', type: 'text' },
    { schema: 'app', table: 'tasks', name: 'id', type: 'uuid' },
  ];

  it('returns every row without a filter', () => {
    expect(filterDbRows('columns', columns, '  ')).toHaveLength(2);
  });

  it('matches schema, table, column or type, ignoring case', () => {
    expect(filterDbRows('columns', columns, 'USERS')).toEqual([columns[0]]);
    expect(filterDbRows('columns', columns, 'uuid')).toEqual([columns[1]]);
    expect(filterDbRows('columns', columns, 'app')).toEqual([columns[1]]);
  });

  it('matches an enum by one of its values', () => {
    const enums = [{ schema: 'public', name: 'mood', values: ['sad', 'happy'] }];
    expect(filterDbRows('enums', enums, 'happ')).toHaveLength(1);
    expect(filterDbRows('enums', enums, 'angry')).toHaveLength(0);
  });
});

describe('roleAttributes', () => {
  const base = {
    canLogin: false, isSuperuser: false, canCreateRole: false, canCreateDb: false,
    bypassRls: false, inherit: true, connectionLimit: -1,
  };

  it('says a group role cannot log in and nothing else', () => {
    expect(roleAttributes(base, t)).toEqual(['no login']);
  });

  it('names the powerful attributes', () => {
    expect(roleAttributes({ ...base, canLogin: true, bypassRls: true, inherit: false, connectionLimit: 5 }, t)).toEqual([
      'can log in', 'bypasses RLS', 'no inherit', '5 connections max',
    ]);
  });
});
