import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTranslator } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import errors from '../../messages/en/errors.json';
import { messageFallback } from '@/lib/i18n/config';
import { REQUEST_LAYER_MESSAGES, errorText } from '@/lib/i18n/error-text';
import type { Translator } from '@/lib/i18n/translator';

const onError = vi.fn();
const translator = (messages: Record<string, string>) =>
  createTranslator({ locale: 'de', messages: { errors: messages }, namespace: 'errors', onError, getMessageFallback: messageFallback } as never) as unknown as Translator<'errors'>;
const t = translator({
  SIGNUP_OTP_INVALID: 'Falscher Code',
  NETWORK_ERROR: 'Server nicht erreichbar',
  REQUEST_FAILED: 'Anfrage fehlgeschlagen: {status}',
  auth_service_unavailable: 'In {retryAfterSeconds, number} s erneut versuchen',
  EDIT_CONFLICT: 'Geändert: {changed}',
  EDIT_CONFLICT_ITEM: '{item, select, name {Name} tags {Tags} other {{item}}}',
  captcha_failed: '{form, select, signup {Registrieren} other {Anmelden}}',
});
/** An error as request() in lib/api.ts throws it: without a code of its own, `code` repeats the message. */
const thrown = (message: string, extra: object = {}) => Object.assign(new Error(message), { code: message }, extra);

afterEach(() => {
  onError.mockClear();
  vi.unstubAllEnvs();
});

describe('errorText', () => {
  it('shows the catalog message of a known code', () => {
    expect(errorText(thrown('Invalid verification code', { code: 'SIGNUP_OTP_INVALID' }), t)).toBe('Falscher Code');
  });

  it('shows the text of the server for an unknown code and for no code', () => {
    expect(errorText(thrown('Something new', { code: 'BRAND_NEW' }), t)).toBe('Something new');
    expect(errorText(thrown('User account not found.'), t)).toBe('User account not found.');
    expect(errorText(thrown('Unauthorized'), t)).toBe('Unauthorized');
    expect(errorText(thrown('a, b', { code: ['a', 'b'] }), t)).toBe('a, b');
    expect(onError).not.toHaveBeenCalled();
  });

  it('shows the fallback when there is no text at all', () => {
    for (const err of [new Error(''), undefined, null, {}, 'text']) expect(errorText(err, t, { fallback: 'Failed' })).toBe('Failed');
    expect(errorText({}, t)).toBe('');
  });

  it('fills a message from the details of the server and from the page', () => {
    const down = thrown('retry in 5 s', { code: 'auth_service_unavailable', details: { retryAfterSeconds: 5, other: {} } });
    expect(errorText(down, t)).toBe('In 5 s erneut versuchen');
    const captcha = thrown('The human check failed.', { code: 'captcha_failed' });
    expect(errorText(captcha, t, { values: { form: 'signup' } })).toBe('Registrieren');
    expect(errorText(captcha, t, { values: { form: 'login' } })).toBe('Anmelden');
  });

  it('writes a list of ids with the message of one item', () => {
    const conflict = (changed: unknown) => thrown('name and tags were changed', { code: 'EDIT_CONFLICT', details: { changed } });
    expect(errorText(conflict(['name', 'tags', 'color']), t)).toBe('Geändert: Name, Tags, color');
    for (const other of [[], [1, 2], undefined]) expect(errorText(conflict(other), t)).toBe('name and tags were changed');
  });

  it.each(['production', 'test'])('shows the text of the server when a message cannot be written (%s)', (env) => {
    vi.stubEnv('NODE_ENV', env);
    expect(errorText(thrown('retry later', { code: 'auth_service_unavailable' }), t)).toBe('retry later');
  });

  it('recognizes the sentences of the request layer', () => {
    expect(errorText(new Error("Can't reach the server. Check your connection and try again."), t)).toBe('Server nicht erreichbar');
    expect(errorText(thrown('Request failed: 500', { status: 500 }), t)).toBe('Anfrage fehlgeschlagen: 500');
  });

  it('keeps the list of those sentences equal to the source and to the English catalog', () => {
    const source = ['api.ts', 'network-error.ts'].map((f) => readFileSync(join(__dirname, '..', f), 'utf8')).join('\n');
    for (const [text, key] of Object.entries(REQUEST_LAYER_MESSAGES)) {
      expect(source).toContain(text);
      expect(errors[key]).toBe(text);
    }
    expect(source).toContain('`Request failed: ${res.status}`');
  });
});
