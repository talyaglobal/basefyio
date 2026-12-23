import { langAttributes } from '../i18n/mail-locale';
import { mailText } from '../i18n/mail-text';

/** Two-factor authentication was turned on or off for an account. */
export function twoFactorMail(change: 'enabled' | 'disabled', locale = 'en'): { subject: string; html: string } {
  const t = mailText(locale, 'account.twoFactor');
  const html = `<h2>${t(`${change}.title`)}</h2><p>${t(`${change}.text`)}</p><p>${t('notYou')}</p>`;
  return { subject: t.text(`${change}.subject`), html: plainMail(html, locale) };
}

/** A mail without the layout still says which language it is in; the English one stays bare. */
export function plainMail(html: string, locale: string): string {
  return locale === 'en' ? html : `<div${langAttributes(locale)}>${html}</div>`;
}
