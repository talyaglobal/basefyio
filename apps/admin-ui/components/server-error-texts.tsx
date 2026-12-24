'use client';

import { useEffect } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import type { AnyLocaleCode } from '@basefyio/i18n';
import { setPlanLimitText } from '@/lib/api';
import { errorText } from '@/lib/i18n/error-text';
import { serverErrorLoader } from '@/lib/i18n/server-errors';
import { setRefusalTextLoader } from '@/lib/refusal-texts';

/**
 * Connects the request layer, which has no translator, to the texts: the catalog of the API's error codes
 * (downloaded with the first refused request) and the toast of a reached plan limit.
 */
export function ServerErrorTexts({ planLimit, upgrade }: { planLimit: string; upgrade: string }) {
  const locale = useLocale() as AnyLocaleCode;
  const t = useTranslations('errors');

  useEffect(() => {
    const load = serverErrorLoader(locale);
    setRefusalTextLoader(load);
    return () => {
      load.stop();
      setRefusalTextLoader(undefined);
    };
  }, [locale]);

  useEffect(() => {
    setPlanLimitText({ upgrade, say: (err) => errorText(err, t, { fallback: planLimit }) });
  }, [planLimit, upgrade, t]);

  return null;
}
