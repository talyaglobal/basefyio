import type { AnyLocaleCode } from '@basefyio/i18n';
import auth from '../../messages/en/auth.json';
import common from '../../messages/en/common.json';
import errors from '../../messages/en/errors.json';

/**
 * The source catalogs. A new namespace is a file in messages/en plus an entry here. Server only: a
 * client component that imports a value from this file ships every catalog to the browser.
 */
const ENGLISH = { auth, common, errors };

export type AppMessages = typeof ENGLISH;
export type Namespace = keyof AppMessages;
type Tree = { [key: string]: string | Tree };

/** What the root layout gives to every page. Everything else belongs to a segment (components/segment-messages.tsx). */
export const ROOT_NAMESPACES = ['common', 'errors'] as const satisfies readonly Namespace[];

/**
 * A translation laid over English: a missing, empty or misshapen entry shows the English text, and a
 * key English does not have is dropped.
 */
export function overEnglish<T extends Tree>(english: T, translated: unknown): T {
  const source = (translated && typeof translated === 'object' ? translated : {}) as Record<string, unknown>;
  return Object.fromEntries(
    Object.entries(english).map(([key, text]) => {
      const own = Object.prototype.hasOwnProperty.call(source, key) ? source[key] : undefined;
      if (typeof text !== 'string') return [key, overEnglish(text, own)];
      return [key, typeof own === 'string' && own.trim() ? own : text];
    }),
  ) as T;
}

async function loadNamespace(locale: AnyLocaleCode, namespace: string): Promise<unknown> {
  try {
    return (await import(`../../messages/${locale}/${namespace}.json`)).default;
  } catch {
    // Not translated yet: the whole namespace stays English.
    return undefined;
  }
}

/** All namespaces of a language with English under them. Use loadMessages(), which keeps the result. */
export async function mergeWithEnglish(locale: AnyLocaleCode, load = loadNamespace): Promise<AppMessages> {
  const names = Object.keys(ENGLISH) as Namespace[];
  const loaded = await Promise.all(names.map(async (n) => [n, await load(locale, n)] as const));
  return overEnglish(ENGLISH, Object.fromEntries(loaded));
}

const merged = new Map<AnyLocaleCode, Promise<AppMessages>>();

/** Every namespace of one language, for the server. Merged once per language and process. */
export function loadMessages(locale: AnyLocaleCode): Promise<AppMessages> {
  if (locale === 'en') return Promise.resolve(ENGLISH);
  let messages = merged.get(locale);
  if (!messages) merged.set(locale, (messages = mergeWithEnglish(locale)));
  return messages;
}

/** Only the named namespaces: what a layout hands to the browser. */
export async function pickMessages<N extends Namespace>(
  locale: AnyLocaleCode,
  namespaces: readonly N[],
): Promise<Pick<AppMessages, N>> {
  const all = await loadMessages(locale);
  return Object.fromEntries(namespaces.map((n) => [n, all[n]])) as Pick<AppMessages, N>;
}
