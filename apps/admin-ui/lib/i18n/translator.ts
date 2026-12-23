import type { Messages, NamespaceKeys, NestedKeyOf, useTranslations } from 'next-intl';

/** The `t` of one namespace, for a helper that takes it as an argument: Translator<'auth.login'>. */
export type Translator<Path extends NamespaceKeys<Messages, NestedKeyOf<Messages>>> = ReturnType<typeof useTranslations<Path>>;
