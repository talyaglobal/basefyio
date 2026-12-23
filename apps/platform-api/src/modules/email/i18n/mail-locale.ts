import { enabledLocales, getLocale, isLocale } from '@basefyio/i18n';

/** What a send site knows about the language of the person it writes to. Everything is optional. */
export interface MailRecipient {
  /** A language stated for this very mail (the sign-up form sends the page's language). */
  locale?: string | null;
  /** The recipient's account; without it the account is looked up by e-mail address. */
  userId?: string | null;
  /** `User.locale` when the caller has already loaded the account: null means none is saved. */
  userLocale?: string | null;
  /** The language stored with the invitation, subscription or application this mail is about. */
  storedLocale?: string | null;
}

/** The languages of `I18N_EMAIL_LOCALES`. English alone when it is unset; the pseudo-locale never in production. */
export function mailLocales(env: NodeJS.ProcessEnv = process.env): string[] {
  return enabledLocales('email', env, { allowPseudo: env.NODE_ENV !== 'production' });
}

/** The first known language of the list, or English when it is not switched on for mail. */
export function pickMailLocale(candidates: Array<string | null | undefined>, enabled: string[]): string {
  const known = candidates.find((c) => isLocale(c) || (!!c && enabled.includes(c)));
  return known && enabled.includes(known) ? known : 'en';
}

/** ` lang="tr" dir="ltr"`, or nothing for English: those mails stay as they were. */
export function langAttributes(locale: string): string {
  return locale === 'en' ? '' : ` lang="${locale}" dir="${getLocale(locale)?.dir ?? 'ltr'}"`;
}

/** Marks text that exists in English only (changelog entries, incident reports) inside a translated mail. */
export function englishAttributes(locale: string): string {
  return locale === 'en' ? '' : ' lang="en" dir="ltr"';
}

/** Mirrors the inline and block styles of a mail for a right-to-left language. */
export function mirrorStyles(html: string): string {
  const mirror = (css: string) =>
    css
      .replace(/(text-align:\s*|border-|padding-|margin-)(left|right)/g, (_m, p: string, side: string) => p + (side === 'left' ? 'right' : 'left'))
      // Spaced letters break the joins of Arabic script.
      .replace(/letter-spacing:\s*0\.\d+px;?/g, '');
  return html
    .replace(/style="[^"]*"/g, mirror)
    .replace(/<style>[\s\S]*?<\/style>/g, mirror);
}
