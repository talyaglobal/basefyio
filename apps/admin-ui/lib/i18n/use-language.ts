'use client';

import { useCallback, useContext, useEffect, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { getLocale, isLocale, parseLocaleCookie, serializeLocaleCookie, type AnyLocaleCode } from '@basefyio/i18n';
import { EnabledLocalesContext } from '@/components/i18n-provider';
import { api } from '@/lib/api';
import { hasSession } from '@/lib/auth';
import type { UserProfile } from '@/lib/types';
import {
  applyLocaleSync,
  clearPendingLocale,
  forgetLocaleBase,
  localeSyncAction,
  readLocaleBase,
  rememberPendingLocale,
  saveLocaleChoice,
  takePendingLocale,
  takeSignupLocale,
  type LocaleSyncEffects,
} from '@/lib/i18n/profile-sync';

/** The language's own name, from the registry: never write one in this app. */
export const nativeName = (code: string) => getLocale(code)?.nativeName ?? code;

function writeLocaleCookie(code: AnyLocaleCode) {
  document.cookie = serializeLocaleCookie(code, {
    hostname: window.location.hostname,
    secure: window.location.protocol === 'https:',
  });
}

const effects: LocaleSyncEffects = {
  readCookie: () => parseLocaleCookie(document.cookie),
  writeCookie: writeLocaleCookie,
  saveProfile: (code) => api.auth.updateProfile({ locale: code }),
};

/**
 * True once the saved language and the cookie have been dealt with in this page load, by the sync or
 * by a choice of the signed-in user. A profile read that started before the choice was saved still
 * holds the old language and must not undo it. Signing out loads a new page, which resets this.
 */
let settled = false;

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
      // Signed out: remember it, so that the language saved on the account does not undo it after sign-in.
      if (!hasSession()) {
        forgetLocaleBase();
        return rememberPendingLocale(code);
      }
      // Signed in: this choice is newer than anything pending.
      clearPendingLocale();
      if (!isLocale(code)) return;
      settled = true;
      try {
        await saveLocaleChoice(code, effects);
      } catch {
        toast.error(t('saveFailed'));
      }
    },
    [locale, router, t],
  );

  return { locale, enabled, pending, chooseLocale };
}

/** Brings the account's saved language and the cookie together once per page load; the rules are in localeSyncAction(). */
export function useLocaleProfileSync(profile: UserProfile | null) {
  const locale = useLocale();
  const enabled = useContext(EnabledLocalesContext);
  const router = useRouter();

  useEffect(() => {
    if (!profile || settled) return;
    settled = true;
    const action = localeSyncAction({
      profileLocale: profile.locale,
      cookieLocale: effects.readCookie(),
      baseLocale: readLocaleBase(),
      pendingLocale: takePendingLocale(),
      enabled,
    });
    const signedUpIn = takeSignupLocale(profile.locale);
    if (action.type !== 'save-profile' && signedUpIn) {
      // Saved for the mails. No cookie: the page's language may have been a guess, and only choices go there.
      api.auth.updateProfile({ locale: signedUpIn }).catch(() => {});
    }
    // The cookie is written at once, a save runs in the background; after a failure the next page load tries again.
    void applyLocaleSync(action, profile.locale, effects);
    if (action.type !== 'none' && action.locale !== locale) router.refresh();
  }, [profile, enabled, locale, router]);
}
