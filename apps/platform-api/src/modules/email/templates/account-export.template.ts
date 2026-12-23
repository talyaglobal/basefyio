import { baseLayout, ctaButton } from './base.template';
import { escapeHtml } from '../html-to-text';
import { mailText } from '../i18n/mail-text';

interface AccountExportReadyData {
  displayName: string;
  /** Account page that holds the download; the file itself is never attached. */
  downloadUrl: string;
  /** Already formatted, e.g. "2026-12-28 14:05 UTC". */
  expiresAt: string;
}

/** "Download my data": the archive the user asked for is ready. */
export function accountExportReadyTemplate(data: AccountExportReadyData, locale = 'en'): string {
  const t = mailText(locale, 'account.exportReady');
  const content = `
    <div class="body">
      <h1 class="greeting">${t('title')}</h1>
      <p class="text">
        ${t('intro', { name: data.displayName })}
      </p>

      ${ctaButton(data.downloadUrl, t('download'))}

      <p class="text">
        ${t('expiry', { date: data.expiresAt })}
      </p>

      <div class="info-card">
        <div class="info-card-title">${mailText(locale, 'common')('notYou')}</div>
        <p style="font-size: 14px; color: #475569; margin: 0;">
          ${t('notYou')}
        </p>
      </div>
    </div>`;

  return baseLayout(content, '', locale);
}

/** The one-time code that confirms an export request of an account without a password. */
export function accountExportCodeTemplate(data: { displayName: string; code: string }, locale = 'en'): string {
  const t = mailText(locale, 'account.exportCode');
  const content = `
    <div class="body">
      <h1 class="greeting">${t('title')}</h1>
      <p class="text">
        ${t('intro', { name: data.displayName })}
      </p>
      <p style="font-size: 28px; font-weight: 700; letter-spacing: 6px; text-align: center; margin: 24px 0;">${escapeHtml(data.code)}</p>
      <p class="text">${t('expiry')}</p>

      <div class="info-card">
        <div class="info-card-title">${mailText(locale, 'common')('notYou')}</div>
        <p style="font-size: 14px; color: #475569; margin: 0;">
          ${t('notYou')}
        </p>
      </div>
    </div>`;

  return baseLayout(content, '', locale);
}
