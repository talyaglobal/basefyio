import { getLocale } from '@basefyio/i18n';

/**
 * The languages of the Cloudflare Turnstile widget, as listed on
 * https://developers.cloudflare.com/turnstile/reference/supported-languages/ (read 2026-12-23).
 */
const WIDGET_LANGUAGES = new Set(
  (
    'ar-eg ar bg-bg bg zh-cn zh zh-tw hr-hr hr cs-cz cs da-dk da nl-nl nl en-us en fa-ir fa fi-fi fi fr-fr fr de-de de ' +
    'el-gr el he-il he hi-in hi hu-hu hu id-id id it-it it ja-jp ja ko-kr ko lt-lt lt ms-my ms nb-no nb pl-pl pl pt-br pt ' +
    'ro-ro ro ru-ru ru sr-ba sr sk-sk sk sl-si sl es-es es sw-ke sw sv-se sv tl-ph tl th-th th tr-tr tr uk-ua uk vi-vn vi'
  ).split(' '),
);

/**
 * The widget's code for an interface language. 'auto', its own choice from the browser's languages,
 * where it has none (an unknown code would give English) and for the pseudo-locale.
 */
export function turnstileLanguage(code: string): string {
  const locale = getLocale(code);
  if (!locale || locale.code === 'en-XA') return 'auto';
  const { language, region } = new Intl.Locale(locale.intl);
  return [`${language}-${region}`.toLowerCase(), language].find((c) => WIDGET_LANGUAGES.has(c)) ?? 'auto';
}
