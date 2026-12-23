import { baseLayout, ctaButton } from './base.template';
import { escapeHtml } from '../html-to-text';
import { mailText } from '../i18n/mail-text';

interface ForgotPasswordData {
  displayName: string;
  resetUrl: string;
  expiresInMinutes: number;
}

export function forgotPasswordTemplate(data: ForgotPasswordData, locale = 'en'): string {
  const t = mailText(locale, 'account.passwordReset');
  const content = `
    <div class="body">
      <div style="text-align: center;">
        <div class="icon-circle icon-purple">&#128275;</div>
      </div>
      <h1 class="greeting">${t('title')}</h1>
      <p class="text">
        ${t('intro', { name: data.displayName })}
      </p>

      ${ctaButton(data.resetUrl, t('submit'))}

      <div class="info-card">
        <div class="info-card-title">${t('important')}</div>
        <p style="font-size: 14px; color: #475569; margin: 0;">
          ${t('expiry', { minutes: data.expiresInMinutes })}
        </p>
      </div>

      <div class="divider"></div>

      <p class="text" style="font-size: 13px; color: #94a3b8;">
        ${t('copyLink')}<br />
        <a href="${escapeHtml(data.resetUrl)}" style="color: #2563eb; word-break: break-all;">${escapeHtml(data.resetUrl)}</a>
      </p>
    </div>`;

  return baseLayout(content, '', locale);
}
