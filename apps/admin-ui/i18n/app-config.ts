import type { AnyLocaleCode } from '@basefyio/i18n';
import type { AppMessages } from '@/lib/i18n/messages';

// Typed keys: `t('no.such.key')` does not compile (English is the source of the shape).
declare module 'next-intl' {
  interface AppConfig {
    Locale: AnyLocaleCode;
    Messages: AppMessages;
  }
}
