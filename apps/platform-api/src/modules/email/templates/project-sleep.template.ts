import { baseLayout } from './base.template';
import { escapeHtml } from '../html-to-text';
import { mailText } from '../i18n/mail-text';

/**
 * The two notices an idle project produces: a warning while there is still
 * time to keep it active, and the confirmation once it has been deactivated.
 *
 * Both say the same three things, because they are the three a customer
 * actually worries about: nothing has been deleted, activating it takes one
 * click, and here is why it happened.
 */

const BUTTON =
  "display: inline-block; background-color: #2563eb; color: #ffffff; text-decoration: none; " +
  "padding: 14px 36px; border-radius: 10px; font-family: -apple-system, BlinkMacSystemFont, " +
  "'Segoe UI', Roboto, sans-serif; font-size: 15px; font-weight: 600; letter-spacing: 0.2px;";

export function projectSleepWarningTemplate(data: {
  projectName: string;
  idleDays: number;
  daysLeft: number;
  dashboardUrl: string;
}, locale = 'en'): string {
  const t = mailText(locale, 'projects.sleepWarning');
  const content = `
      <div class="body">
        <div style="text-align: center;">
          <div class="icon-circle icon-purple">&#9203;</div>
        </div>
        <h1 class="greeting">${t('title', { project: data.projectName })}</h1>
        <p class="text">
          ${t('intro', { days: data.idleDays })}
        </p>

        <div class="info-card">
          <div class="info-card-title">${t('deadline')}</div>
          <div class="info-card-value">${t('daysLeft', { days: data.daysLeft })}</div>
        </div>

        <p class="text">
          ${t('safe')}
        </p>

        <p class="text">${t('keep')}</p>

        <div style="text-align: center; margin: 28px 0;">
          <a href="${escapeHtml(data.dashboardUrl)}" target="_blank" style="${BUTTON}">${t('open')}</a>
        </div>

        <div class="divider"></div>

        <p class="text" style="font-size: 13px; color: #94a3b8;">
          ${mailText(locale, 'projects')('ownerReason')}
        </p>
      </div>`;
  return baseLayout(content, '', locale);
}

export function projectAsleepTemplate(data: {
  projectName: string;
  idleDays: number;
  dashboardUrl: string;
}, locale = 'en'): string {
  const t = mailText(locale, 'projects.asleep');
  const content = `
      <div class="body">
        <div style="text-align: center;">
          <div class="icon-circle icon-blue">&#9208;</div>
        </div>
        <h1 class="greeting">${t('title', { project: data.projectName })}</h1>
        <p class="text">
          ${t('intro', { days: data.idleDays })}
        </p>

        <p class="text">
          ${t('safe')}
        </p>

        <div style="text-align: center; margin: 28px 0;">
          <a href="${escapeHtml(data.dashboardUrl)}" target="_blank" style="${BUTTON}">${t('activate')}</a>
        </div>

        <div class="divider"></div>

        <p class="text" style="font-size: 13px; color: #94a3b8;">
          ${mailText(locale, 'projects')('ownerReason')}
        </p>
      </div>`;
  return baseLayout(content, '', locale);
}
