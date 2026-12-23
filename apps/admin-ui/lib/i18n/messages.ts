import type { AnyLocaleCode } from '@basefyio/i18n';
import common from '../../messages/en/common.json';

/** The source catalogs. A new namespace is a file in messages/en plus an entry here. */
const ENGLISH = { common };

export type AppMessages = typeof ENGLISH;
type Tree = { [key: string]: string | Tree };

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

export async function loadMessages(locale: AnyLocaleCode): Promise<AppMessages> {
  if (locale === 'en') return ENGLISH;
  const names = Object.keys(ENGLISH) as (keyof AppMessages)[];
  const loaded = await Promise.all(names.map(async (n) => [n, await loadNamespace(locale, n)] as const));
  return overEnglish(ENGLISH, Object.fromEntries(loaded));
}
