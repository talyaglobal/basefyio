import { ConfigService } from '@nestjs/config';
import { EmailService } from '../email.service';
import { mailLocales, type MailRecipient } from './mail-locale';

const config = { get: () => undefined } as unknown as ConfigService;
const service = (saved: string | null | Error) => {
  const findFirst = jest.fn(async (_q: any) => {
    if (saved instanceof Error) throw saved;
    return { locale: saved };
  });
  const svc = new EmailService(config, undefined, { user: { findFirst } } as any);
  Object.assign(svc as any, { logger: { warn: jest.fn() } });
  return { svc, findFirst };
};

afterEach(() => delete process.env.I18N_EMAIL_LOCALES);

describe('EmailService.languageFor', () => {
  const cases: Array<[string, string | undefined, string | null | Error, MailRecipient, string]> = [
    ['the stated language comes first', 'en,tr,de,fr', 'de', { locale: 'tr', storedLocale: 'fr' }, 'tr'],
    ['then the one saved on the account', 'en,tr,de,fr', 'de', { storedLocale: 'fr' }, 'de'],
    ['then the one stored with the record', 'en,tr,de,fr', null, { storedLocale: 'fr' }, 'fr'],
    ['then English', 'en,tr', null, {}, 'en'],
    ['an unknown stated language is ignored', 'en,tr', 'tr', { locale: 'xx' }, 'tr'],
    ['a stated language that is off gives way to the saved one', 'en,tr', 'tr', { locale: 'fr' }, 'tr'],
    ['a saved language that is off gives way to the stored one', 'en,fr', 'tr', { storedLocale: 'fr' }, 'fr'],
    ['no candidate that is on gives English', 'en,de', 'tr', { locale: 'fr', storedLocale: 'es' }, 'en'],
    ['a stated English wins over a saved language', 'en,tr', 'tr', { locale: 'en', storedLocale: 'tr' }, 'en'],
    ['a saved English wins over a stored language', 'en,tr', 'en', { storedLocale: 'tr' }, 'en'],
    ['a loaded account is not asked for again', 'en,tr,de', 'de', { userLocale: 'tr' }, 'tr'],
    ['a loaded account without a language falls to the record', 'en,fr,de', 'de', { userLocale: null, storedLocale: 'fr' }, 'fr'],
    ['a failing lookup does not stop the mail', 'en,tr', new Error('db down'), {}, 'en'],
    ['an unset list switches everything off', undefined, 'tr', { locale: 'tr', storedLocale: 'tr' }, 'en'],
    ['an empty list switches everything off', '', 'tr', { locale: 'tr' }, 'en'],
    ['a list with unknown codes only is English', 'xx', 'tr', { locale: 'tr' }, 'en'],
  ];
  it.each(cases)('%s', async (_name, list, saved, recipient, expected) => {
    if (list !== undefined) process.env.I18N_EMAIL_LOCALES = list;
    const { svc } = service(saved);
    await expect(svc.languageFor('Ada@Example.test', recipient)).resolves.toBe(expected);
  });

  it('asks by account id when it is known, else by address, and not at all when it need not', async () => {
    process.env.I18N_EMAIL_LOCALES = 'en,tr';
    const { svc, findFirst } = service('tr');
    await svc.languageFor('Ada@Example.test', { userId: 'u1' });
    expect(findFirst.mock.calls[0][0].where).toEqual({ id: 'u1' });
    await svc.languageFor('Ada@Example.test');
    expect(findFirst.mock.calls[1][0].where).toEqual({ email: { in: ['Ada@Example.test', 'ada@example.test'] } });
    await svc.languageFor('a@example.test', { locale: 'tr' });
    await svc.languageFor('a@example.test', { locale: 'en' });
    await svc.languageFor('a@example.test', { userLocale: null });
    process.env.I18N_EMAIL_LOCALES = 'en';
    await svc.languageFor('a@example.test');
    expect(findFirst).toHaveBeenCalledTimes(2);
  });

  it('works without a database', async () => {
    process.env.I18N_EMAIL_LOCALES = 'en,tr';
    await expect(new EmailService(config).languageFor('a@example.test', { storedLocale: 'tr' })).resolves.toBe('tr');
  });
});

it('keeps the pseudo-locale out of production', () => {
  expect(mailLocales({ NODE_ENV: 'production', I18N_EMAIL_LOCALES: 'tr,en-XA' })).not.toContain('en-XA');
  expect(mailLocales({ NODE_ENV: 'test', I18N_EMAIL_LOCALES: 'tr,en-XA' })).toContain('en-XA');
});
