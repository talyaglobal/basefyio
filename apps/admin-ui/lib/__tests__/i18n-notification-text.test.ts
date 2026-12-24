import { createFormatter, createTranslator } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { messageFallback } from '@/lib/i18n/config';
import { notificationText, type NotificationWriter } from '@/lib/i18n/notification-text';

/** That every kind of the API is covered, in English, is checked by apps/platform-api/src/docs/admin-ui-notifications.spec.ts. */
const messages = {
  someone: 'Jemand',
  unnamedProject: 'ein Projekt',
  projectField: { name: 'Name', tags: 'Tags' },
  PROJECT_UPDATED: { title: 'Projekt geändert', message: '{actor} hat „{name}“ geändert.', messageWithChanges: '{actor} hat „{name}“ geändert ({changes}).' },
  PROJECT_PURGE_WARNING: { title: 'Achtung', message: '„{name}“ in {hours, plural, one {# Stunde} other {# Stunden}} weg.' },
  PROJECT_OPENED_BY_REQUEST: { title: 'Wieder aktiv', message: '„{name}“ ist wieder aktiv.', messageWithSlots: '„{name}“ ist wieder aktiv: {used, number} von {max, number}.' },
  PROJECT_DELETED: { title: 'Entfernt', message: '{broken' },
};
const onError = vi.fn();
const writer: NotificationWriter = {
  t: createTranslator({ locale: 'de', messages: { notifications: messages }, namespace: 'notifications', onError, getMessageFallback: messageFallback } as never) as never,
  list: (items) => createFormatter({ locale: 'de' }).list(items, { type: 'unit' }),
};
const stored = { title: 'Project updated', message: 'Ada updated "Shop".' };
const write = (kind?: string | null, params?: Record<string, unknown> | null) => notificationText({ ...stored, kind, params }, writer);

afterEach(() => vi.unstubAllEnvs());

describe('notificationText', () => {
  it('writes a known kind in the language of the reader', () => {
    expect(write('PROJECT_UPDATED', { actor: 'Ada', name: 'Shop' })).toEqual({ title: 'Projekt geändert', message: 'Ada hat „Shop“ geändert.' });
    expect(write('PROJECT_UPDATED', { actor: 'Ada', name: 'Shop', changes: ['name', 'tags'] }).message).toBe('Ada hat „Shop“ geändert (Name, Tags).');
    expect(write('PROJECT_PURGE_WARNING', { name: 'Shop', hours: 1 }).message).toBe('„Shop“ in 1 Stunde weg.');
  });

  it('has a word for a name that is missing', () => {
    expect(write('PROJECT_UPDATED', null).message).toBe('Jemand hat „ein Projekt“ geändert.');
  });

  it('names the project count of a project a request opened, when it is known', () => {
    expect(write('PROJECT_OPENED_BY_REQUEST', { name: 'Shop', used: 2, max: 3 }).message).toBe('„Shop“ ist wieder aktiv: 2 von 3.');
    expect(write('PROJECT_OPENED_BY_REQUEST', { name: 'Shop', used: 2, max: null }).message).toBe('„Shop“ ist wieder aktiv.');
  });

  it('shows the stored text for an old row, an unknown kind and params that say too little', () => {
    for (const kind of [undefined, null, '', 'BRAND_NEW', 'constructor']) expect(write(kind, { name: 'Shop' })).toEqual(stored);
    expect(write('PROJECT_PURGE_WARNING', { name: 'Shop' })).toEqual(stored);
    expect(write('PROJECT_UPDATED', { name: 'Shop', changes: ['region'] })).toEqual(stored);
    expect(write('FEEDBACK_REPORTER_NOTIFIED', {})).toEqual(stored);
  });

  it.each(['production', 'test'])('shows the stored text when a message is missing or broken (%s)', (env) => {
    vi.stubEnv('NODE_ENV', env);
    expect(write('PROJECT_DELETED', { name: 'Shop' })).toEqual(stored);
    expect(write('PROJECT_CREATED', { name: 'Shop' })).toEqual(stored);
  });
});
