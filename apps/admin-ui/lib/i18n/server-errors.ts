import { createTranslator } from 'next-intl';
import type { AnyLocaleCode } from '@basefyio/i18n';
import { SERVER_TIME_ZONE, messageFallback, reportI18nError } from '@/lib/i18n/config';
import { overEnglish, type Tree } from '@/lib/i18n/over-english';

type Values = Record<string, string | number>;
type Catalog = Record<string, string>;
type Load = (locale: AnyLocaleCode) => Promise<{ default: unknown }>;

const file: Load = (locale) => import(`../../messages/${locale}/serverErrors.json`);

let current: ((key: string, values: Values) => string | undefined) | undefined;

/** The sentence of an error code in the page's language; undefined while the catalog is not here, or for an unknown code. */
export function serverErrorText(code: string, values: Values): string | undefined {
  return current?.(code, values);
}

/**
 * Downloads serverErrors.json once for a language and makes `serverErrorText` answer in it. English lies
 * under every language. A language that cannot be loaded gives English; a failed download is tried again.
 * `stop` keeps a late download of a language the page has left from taking over.
 */
export function serverErrorLoader(locale: AnyLocaleCode, load: Load = file): (() => Promise<void>) & { stop: () => void } {
  let running: Promise<void> | undefined;
  current = undefined;
  let live = true;
  const run = async () => {
    const [english, own] = await Promise.all([load('en'), locale === 'en' ? undefined : load(locale).catch(() => undefined)]);
    const catalog = overEnglish(english.default as Tree, own?.default) as Catalog;
    const t = createTranslator({
      locale,
      messages: { serverErrors: catalog },
      namespace: 'serverErrors',
      timeZone: SERVER_TIME_ZONE,
      onError: reportI18nError,
      getMessageFallback: messageFallback,
    }) as unknown as (key: string, values: Values) => string;
    if (!live) return;
    current = (key, values) => {
      if (!Object.prototype.hasOwnProperty.call(catalog, key)) return undefined;
      // A message whose argument is missing cannot be written: the fallback text of the configuration.
      const text = t(key, values);
      return text && text !== `serverErrors.${key}` ? text : undefined;
    };
  };
  const start = () => (running ??= run().catch((err) => {
    running = undefined;
    throw err;
  }));
  return Object.assign(start, {
    stop: () => {
      live = false;
    },
  });
}
