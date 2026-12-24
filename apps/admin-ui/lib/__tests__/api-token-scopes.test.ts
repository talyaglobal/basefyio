import { createTranslator } from 'next-intl';
import { describe, expect, it } from 'vitest';
import { permissionTexts, type PermissionTranslator } from '../api-token-scopes';
import de from '../../messages/de/apiTokens.json';

const t = createTranslator({ locale: 'de', messages: { apiTokens: de }, namespace: 'apiTokens.permissions' }) as unknown as PermissionTranslator;
const texts = permissionTexts(t);
const sql = { resource: 'sql', label: 'SQL', category: 'Database', description: 'Direct SQL access', scopes: [{ scope: 'sql:run', description: 'Run any SQL' }] };
const added = { resource: 'queues', label: 'Queues', category: 'Messaging', description: 'Queues and jobs', scopes: [{ scope: 'queues:read', description: 'List queues' }] };

describe('permissionTexts', () => {
  it('shows the list of the API in the language of the interface', () => {
    expect(texts.category('Storage & Auth')).toBe(de.permissions.category.storageAuth);
    expect(texts.description(sql)).toBe(de.permissions.group.sql.description);
    expect(texts.scope(sql, sql.scopes[0])).toBe(de.permissions.group.sql.run);
  });

  it('keeps the English of a permission that only a newer API knows', () => {
    expect([texts.category(added.category), texts.label(added), texts.description(added), texts.scope(added, added.scopes[0])])
      .toEqual(['Messaging', 'Queues', 'Queues and jobs', 'List queues']);
    expect(texts.scope(sql, { scope: 'sql:admin', description: 'Manage SQL' })).toBe('Manage SQL');
  });
});
