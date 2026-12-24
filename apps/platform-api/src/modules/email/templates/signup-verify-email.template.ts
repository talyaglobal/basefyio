import { baseLayout } from './base.template';
import { escapeHtml } from '../html-to-text';
import { mailText } from '../i18n/mail-text';

interface SignupVerifyEmailData {
  email: string;
  otp: string;
  firstName?: string;
}

export function signupVerifyEmailTemplate(data: SignupVerifyEmailData, locale = 'en'): string {
  const t = mailText(locale, 'account.signupCode');

  const content = `
      <div class="body">
        <div style="text-align: center;">
          <div class="icon-circle icon-blue">&#9993;</div>
        </div>
        <h1 class="greeting">${t('title')}</h1>
        <p class="text">
          ${data.firstName ? t('introNamed', { name: data.firstName }) : t('intro')}
        </p>

        <div class="info-card" style="text-align: center;">
          <div class="info-card-title">${t('code')}</div>
          <div style="font-size: 32px; font-weight: 700; letter-spacing: 6px; color: #2563eb; font-family: monospace; padding: 8px 0;">
            ${escapeHtml(data.otp)}
          </div>
        </div>

        <div class="divider"></div>

        <p class="text" style="font-size: 13px; color: #94a3b8;">
          ${t('expiry')}
        </p>
      </div>`;

  return baseLayout(content, '', locale);
}
