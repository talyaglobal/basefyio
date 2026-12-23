import { enabledLocales, getLocale } from '@basefyio/i18n';
import type Stripe from 'stripe';

/** A language both hosted pages (Checkout and the Billing Portal) accept. */
export type HostedPageLocale = Exclude<
  Stripe.Checkout.SessionCreateParams.Locale & Stripe.BillingPortal.SessionCreateParams.Locale,
  'auto'
>;

/** Every member of the SDK's type: tsc fails here when an SDK update adds or removes one. */
const HOSTED_PAGE_LOCALES: Record<HostedPageLocale, true> = {
  bg: true, cs: true, da: true, de: true, el: true, en: true, 'en-GB': true, es: true, 'es-419': true, et: true,
  fi: true, fil: true, fr: true, 'fr-CA': true, hr: true, hu: true, id: true, it: true, ja: true, ko: true,
  lt: true, lv: true, ms: true, mt: true, nb: true, nl: true, pl: true, pt: true, 'pt-BR': true, ro: true,
  ru: true, sk: true, sl: true, sv: true, th: true, tr: true, vi: true, zh: true, 'zh-HK': true, 'zh-TW': true,
};

export function isHostedPageLocale(code: unknown): code is HostedPageLocale {
  return typeof code === 'string' && Object.prototype.hasOwnProperty.call(HOSTED_PAGE_LOCALES, code);
}

/** `{ locale }` for a session request, or nothing: Stripe refuses a code it does not know, which would block the payment. */
export function localeParam(code?: string | null): { locale?: HostedPageLocale } {
  return isHostedPageLocale(code) ? { locale: code } : {};
}

/** True when the dashboard offers more than English (`I18N_APP_LOCALES`). */
export function hasDashboardLanguages(env: NodeJS.ProcessEnv = process.env): boolean {
  return enabledLocales('app', env).some((l) => l !== 'en');
}

/**
 * The hosted pages' language for a saved `User.locale`. Undefined leaves the choice to Stripe, which
 * follows the browser: only English is on, nothing is saved, or the saved language is not switched on.
 */
export function hostedPageLocale(saved: string | null | undefined, env: NodeJS.ProcessEnv = process.env): HostedPageLocale | undefined {
  if (!saved || !hasDashboardLanguages(env)) return undefined;
  if (!(enabledLocales('app', env) as string[]).includes(saved)) return undefined;
  return localeParam(getLocale(saved)?.stripeCheckout).locale;
}
