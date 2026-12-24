'use client';

import { useEffect, useMemo, useReducer } from 'react';
import { createTranslator, useLocale } from 'next-intl';
import type { AnyLocaleCode } from '@basefyio/i18n';
import { messageFallback } from '@/lib/i18n/config';
import { overEnglish, type Tree } from '@/lib/i18n/over-english';
import { serverTexts, type ServerTexts, type ServerTextTranslator } from '@/lib/i18n/server-texts';

const translators = new Map<AnyLocaleCode, ServerTextTranslator>();
const loading = new Map<AnyLocaleCode, Promise<void>>();

function load(locale: AnyLocaleCode): Promise<void> {
  const running = loading.get(locale);
  if (running) return running;
  const texts = (code: AnyLocaleCode) => import(`../../messages/${code}/serverTexts.json`).then((m) => m.default as Tree);
  const started = Promise.all([texts('en'), locale === 'en' ? undefined : texts(locale).catch(() => undefined)])
    .then(([english, own]) => {
      const t = createTranslator({
        locale,
        messages: { serverTexts: overEnglish(english, own) },
        namespace: 'serverTexts',
        // A text that cannot be written shows the English of the API instead (server-texts.ts).
        onError: () => {},
        getMessageFallback: messageFallback,
      } as never);
      translators.set(locale, t as unknown as ServerTextTranslator);
    })
    .catch(() => {
      // English until the next component asks again.
      loading.delete(locale);
    });
  loading.set(locale, started);
  return started;
}

/**
 * The lines the API writes into reports, in the language of the interface. The catalog is large and few pages show
 * such a line, so it is no namespace of a segment: it is downloaded once per language, by the first component that
 * calls this with `active`, and every line is the API's English until it has arrived.
 */
export function useServerTexts(active = true): ServerTexts {
  const locale = useLocale() as AnyLocaleCode;
  const [, arrive] = useReducer((n: number) => n + 1, 0);
  const ready = translators.has(locale);

  useEffect(() => {
    if (!active || ready) return;
    let mounted = true;
    void load(locale).then(() => {
      if (mounted) arrive();
    });
    return () => {
      mounted = false;
    };
  }, [active, locale, ready]);

  // A new object once the texts are here, so that everything that was written with the old one is written again.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => serverTexts(() => translators.get(locale) ?? null), [locale, ready]);
}
