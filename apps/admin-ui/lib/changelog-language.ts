/** The language side of changelog entries for the browser: which list to ask for, and how to mark an English entry. */

/** The address of the entry list, or of `latest`, in `locale`. English keeps the plain address. */
export const changelogUrl = (locale: string, part: '' | '/latest' = '') =>
  `/api/changelog${part}${locale === 'en' ? '' : `?lang=${encodeURIComponent(locale)}`}`;

/**
 * Attributes for the element that shows an entry's own words. An entry without `lang` comes from a server of the
 * release before, which knows English only.
 */
export function entryLanguage(entry: { lang?: string }, locale: string): { lang?: string; dir?: 'ltr' } {
  return locale === 'en' || entry.lang === locale ? {} : { lang: 'en', dir: 'ltr' };
}
