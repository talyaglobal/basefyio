import { getLocale } from '@basefyio/i18n';
import type { Elements } from '@stripe/react-stripe-js';
import type { ComponentProps } from 'react';

/** The SDK's StripeElementLocale, by way of <Elements>: only the billing page may import the loader package. */
type StripeElementLocale = NonNullable<NonNullable<ComponentProps<typeof Elements>['options']>['locale']>;

/** Every member of the SDK's type: tsc fails here when an SDK update adds or removes one. */
const ELEMENT_LOCALES: Record<Exclude<StripeElementLocale, 'auto'>, true> = {
  ar: true, bg: true, cs: true, da: true, de: true, el: true, en: true, 'en-AU': true, 'en-CA': true, 'en-NZ': true,
  'en-GB': true, es: true, 'es-ES': true, 'es-419': true, et: true, fi: true, fil: true, fr: true, 'fr-CA': true,
  'fr-FR': true, he: true, hu: true, hr: true, id: true, it: true, 'it-IT': true, ja: true, ko: true, lt: true,
  lv: true, ms: true, mt: true, nb: true, nl: true, no: true, pl: true, pt: true, 'pt-BR': true, ro: true, ru: true,
  sk: true, sl: true, sv: true, th: true, tr: true, vi: true, zh: true, 'zh-HK': true, 'zh-TW': true,
};

export function isElementLocale(code: unknown): code is StripeElementLocale {
  return typeof code === 'string' && Object.prototype.hasOwnProperty.call(ELEMENT_LOCALES, code);
}

/** The card form's code for an interface language; English where Stripe has no translation and for an unknown code. */
export function stripeElementLocale(code: string): StripeElementLocale {
  const stripe = getLocale(code)?.stripe;
  return isElementLocale(stripe) ? stripe : 'en';
}
