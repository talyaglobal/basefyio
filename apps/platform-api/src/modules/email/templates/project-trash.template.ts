import { baseLayout } from './base.template';
import { mailText, raw } from '../i18n/mail-text';

const BUTTON =
  "display: inline-block; background-color: #2563eb; color: #ffffff; text-decoration: none; " +
  "padding: 14px 36px; border-radius: 10px; font-family: -apple-system, BlinkMacSystemFont, " +
  "'Segoe UI', Roboto, sans-serif; font-size: 15px; font-weight: 600; letter-spacing: 0.2px;";

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** The last notice before a project in the trash is deleted for good (#262). */
export function projectPurgeWarningTemplate(data: {
  projectName: string;
  hoursLeft: number;
  trashUrl: string;
}, locale = 'en'): string {
  const t = mailText(locale, 'projects.purge');
  const content = `
      <div class="body">
        <div style="text-align: center;">
          <div class="icon-circle icon-purple">&#9888;</div>
        </div>
        <h1 class="greeting">${t('title', { project: raw(escapeHtml(data.projectName)) })}</h1>
        <p class="text">
          ${t('intro')}
        </p>

        <div class="info-card">
          <div class="info-card-title">${t('deadline')}</div>
          <div class="info-card-value">${t('hoursLeft', { hours: data.hoursLeft })}</div>
        </div>

        <p class="text">
          ${t('keep')}
        </p>

        <div style="text-align: center; margin: 28px 0;">
          <a href="${escapeHtml(data.trashUrl)}" target="_blank" style="${BUTTON}">${t('open')}</a>
        </div>

        <div class="divider"></div>

        <p class="text" style="font-size: 13px; color: #94a3b8;">
          ${t('reason')}
        </p>
      </div>`;
  return baseLayout(content, '', locale);
}
