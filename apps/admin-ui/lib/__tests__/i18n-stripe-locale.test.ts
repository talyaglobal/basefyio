import { LOCALES, PSEUDO_LOCALE } from '@basefyio/i18n';
import { describe, expect, it } from 'vitest';
import { isElementLocale, stripeElementLocale } from '@/lib/i18n/stripe-locale';

describe('stripeElementLocale', () => {
  it.each([
    ['en', 'en'],
    ['tr', 'tr'],
    ['pt-BR', 'pt-BR'],
    ['zh-Hans', 'zh'],
    ['hi', 'en'],
    ['ar', 'ar'],
    ['en-XA', 'en'],
    ['xx', 'en'],
    ['', 'en'],
  ])('%s gives %s', (code, expected) => {
    expect(stripeElementLocale(code)).toBe(expected);
  });

  it('every code of the registry is one the SDK accepts', () => {
    for (const l of [...LOCALES, PSEUDO_LOCALE]) expect(isElementLocale(l.stripe), l.code).toBe(true);
  });

  it('refuses codes the SDK does not have', () => {
    for (const code of ['hi', 'zh-Hans', 'toString', undefined]) expect(isElementLocale(code)).toBe(false);
  });
});
