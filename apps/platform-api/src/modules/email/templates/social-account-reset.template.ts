import { baseLayout, ctaButton } from './base.template';
import { mailText, raw } from '../i18n/mail-text';

interface SocialAccountResetData {
  /** Already HTML-escaped. */
  displayName: string;
  providerName: 'Google' | 'GitHub';
  loginUrl: string;
}

/** Answer to "forgot password" for an account that signs in with Google or GitHub (#311). */
export function socialAccountResetTemplate(data: SocialAccountResetData, locale = 'en'): string {
  const t = mailText(locale, 'account.socialReset');
  const provider = data.providerName;
  const content = `
    <div class="body">
      <h1 class="greeting">${t('title', { provider })}</h1>
      <p class="text">
        ${t('intro', { name: raw(data.displayName), provider })}
      </p>

      ${ctaButton(data.loginUrl, t('submit', { provider }))}

      <div class="info-card">
        <div class="info-card-title">${mailText(locale, 'common')('notYou')}</div>
        <p style="font-size: 14px; color: #475569; margin: 0;">
          ${t('ignore')}
        </p>
      </div>
    </div>`;

  return baseLayout(content, '', locale);
}
