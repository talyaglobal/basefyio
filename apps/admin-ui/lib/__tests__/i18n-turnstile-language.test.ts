import { LOCALE_CODES } from '@basefyio/i18n';
import { describe, expect, it } from 'vitest';
import { turnstileLanguage } from '@/lib/i18n/turnstile-language';

describe('turnstileLanguage', () => {
  it('has a widget language for every language of the registry', () => {
    expect(Object.fromEntries(LOCALE_CODES.map((c) => [c, turnstileLanguage(c)]))).toEqual({
      en: 'en-us', tr: 'tr-tr', es: 'es-es', 'pt-BR': 'pt-br', fr: 'fr-fr', de: 'de-de', ru: 'ru-ru',
      'zh-Hans': 'zh-cn', ja: 'ja-jp', ko: 'ko-kr', hi: 'hi-in', id: 'id-id', ar: 'ar',
    });
  });

  it('leaves the choice to the widget otherwise', () => {
    expect(turnstileLanguage('en-XA')).toBe('auto');
    expect(turnstileLanguage('xx')).toBe('auto');
  });
});
