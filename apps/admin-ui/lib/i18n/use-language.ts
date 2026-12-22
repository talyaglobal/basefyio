'use client';

import { useCallback, useContext, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { getLocale, isLocale, serializeLocaleCookie, type AnyLocaleCode } from '@basefyio/i18n';
import { EnabledLocalesContext } from '@/components/i18n-provider';
import { api } from '@/lib/api';
import { hasSession } from '@/lib/auth';

/** The language's own name, from the registry: never write one in this app. */
export const nativeName = (code: string) => getLocale(code)?.nativeName ?? code;

function writeLocaleCookie(code: AnyLocaleCode) {
  document.cookie = serializeLocaleCookie(code, {
    hostname: window.location.hostname,
    secure: window.location.protocol === 'https:',
  });
}

export function useLanguage() {
  const locale = useLocale();
  const enabled = useContext(EnabledLocalesContext);
  const router = useRouter();
  const t = useTranslations('common.language');
  const [pending, startTransition] = useTransition();

  /** An explicit choice: the cookie, the account when signed in, and the page in the new language. */
  const chooseLocale = useCallback(
    async (code: AnyLocaleCode) => {
      writeLocaleCookie(code);
      if (code !== locale) startTransition(() => router.refresh());
      if (!hasSession() || !isLocale(code)) return;
      try {
        await api.auth.updateProfile({ locale: code });
      } catch {
        toast.error(t('saveFailed'));
      }
    },
    [locale, router, t],
  );

  return { locale, enabled, pending, chooseLocale };
}
