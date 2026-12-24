import { readFileSync } from 'node:fs';
import { createTranslator } from 'next-intl';
import { describe, expect, it } from 'vitest';
import { known } from '@/lib/i18n/known-text';
import { silentSource } from '@/lib/realtime-inspector';

const texts = (locale: string, ns: string) => JSON.parse(readFileSync(`messages/${locale}/${ns}.json`, 'utf8'));
/** `t` of a namespace as the page gets it. */
const translator = (locale: string, namespace: string): any => {
  const ns = namespace.split('.')[0];
  return createTranslator({ locale, namespace, messages: { [ns]: texts(locale, ns) }, onError: () => {} } as any);
};

describe('codes of the server in the interface', () => {
  // Every value the API writes today; a missing one would show English in the middle of a translated table.
  const codes: Array<[string, string, string[]]> = [
    ['functions', 'status', ['ok', 'error', 'timeout', 'crashed', 'rejected', 'skipped', 'deferred']],
    ['functions', 'calledBy', ['http', 'cron', 'event', 'async']],
    ['functions.triggers', 'eventStatus', ['pending', 'running', 'delivered', 'dead']],
    ['flows.run', 'status', ['queued', 'running', 'success', 'failed']],
    ['backups.health', 'trigger', ['manual', 'scheduled']],
  ];

  it.each(codes)('%s.%s has a word for every code', (namespace, group, values) => {
    for (const locale of ['en', 'de', 'ja']) {
      for (const value of values) expect(known(translator(locale, namespace), group, value, '(none)'), `${locale} ${value}`).not.toBe('(none)');
    }
    expect(known(translator('de', namespace), group, values[0], values[0])).not.toBe(values[0]);
  });

  it('shows a code it does not know, or a strange one, as it came', () => {
    const t = translator('de', 'functions');
    expect(known(t, 'status', 'paused', 'paused')).toBe('paused');
    expect(known(t, 'status', 'a.b', 'a.b')).toBe('a.b');
    expect(known(t, 'status', null, '—')).toBe('—');
  });

  it('names the writes without an event, and keeps a phrase of a newer API', () => {
    const t = translator('de', 'realtime.limits');
    for (const phrase of ['raw SQL from outside the platform', 'database triggers and functions']) expect(silentSource(phrase, t)).not.toBe(phrase);
    expect(silentSource('SQL editor', t)).toBe(texts('de', 'realtime').limits.source.sqlEditor);
    expect(silentSource('a new one', t)).toBe('a new one');
    expect(silentSource('constructor', t)).toBe('constructor');
  });
});
