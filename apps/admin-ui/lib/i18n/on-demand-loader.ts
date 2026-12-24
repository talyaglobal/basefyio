import type { AnyLocaleCode } from '@basefyio/i18n';
import type { AppMessages, Namespace } from '@/lib/i18n/messages';
import { overEnglish, type Tree } from '@/lib/i18n/over-english';

type JsonModule = { default: unknown };

/** One line per namespace: (locale) => import(`../messages/${locale}/feedbackComposer.json`). */
export type MessageLoaders = Partial<Record<Namespace, (locale: AnyLocaleCode) => Promise<JsonModule>>>;

export interface Loaded<C> {
  Component: C;
  messages: Partial<AppMessages>;
}

/**
 * Loads a component together with its texts, once per language. The texts are static files of the build,
 * like the component's own chunk: cached for good, and still there for a tab that is older than the last
 * release. A language is laid over English like on the server; when only its file cannot be loaded, the
 * component opens in English. When the component or its English texts fail, `load` rejects, and the next
 * call tries again.
 */
export function onDemandLoader<C>(component: () => Promise<C>, loaders: MessageLoaders) {
  const done = new Map<AnyLocaleCode, Loaded<C>>();
  const running = new Map<AnyLocaleCode, Promise<Loaded<C>>>();

  async function namespace(name: Namespace, locale: AnyLocaleCode) {
    const load = loaders[name]!;
    const [english, own] = await Promise.all([
      load('en'),
      locale === 'en' ? undefined : load(locale).catch(() => undefined),
    ]);
    return [name, overEnglish(english.default as Tree, own?.default)] as const;
  }

  async function all(locale: AnyLocaleCode): Promise<Loaded<C>> {
    const [Component, ...texts] = await Promise.all([
      component(),
      ...(Object.keys(loaders) as Namespace[]).map((name) => namespace(name, locale)),
    ] as const);
    const loaded = { Component, messages: Object.fromEntries(texts) as Partial<AppMessages> };
    done.set(locale, loaded);
    return loaded;
  }

  return {
    /** What `load` brought for this language, or undefined before it has. */
    get: (locale: AnyLocaleCode) => done.get(locale),
    load(locale: AnyLocaleCode): Promise<Loaded<C>> {
      const ready = done.get(locale);
      if (ready) return Promise.resolve(ready);
      let promise = running.get(locale);
      if (!promise) {
        promise = all(locale).finally(() => running.delete(locale));
        running.set(locale, promise);
      }
      return promise;
    },
  };
}
