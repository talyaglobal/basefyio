import { baseLayout } from './base.template';
import { escapeHtml } from '../html-to-text';
import { mailText } from '../i18n/mail-text';
import { choiceLabel } from '../../enterprise/enterprise.constants';

/**
 * Enterprise inquiry mails. Everything the requester typed is untrusted: every value goes
 * through `escapeHtml` here and no link is built from it. The requester's copy repeats none of
 * what they typed (only the server-made reference), so the form cannot be used to send
 * arbitrary text to an arbitrary address.
 */

export interface EnterpriseInquiryNotificationData {
  reference: string;
  /** Already formatted by the server (e.g. "22 Dec 2026, 10:00 UTC"). */
  receivedAt: string;
  name: string;
  email: string;
  company: string;
  building: string;
  stack?: string | null;
  projects?: string | null;
  databaseSize?: string | null;
  apiRequests?: string | null;
  monthlyActiveUsers?: string | null;
  startWhen?: string | null;
  compliance?: string | null;
}

export interface EnterpriseInquiryReceivedData {
  reference: string;
}

/** Escaped text with its line breaks kept as `<br />`. */
function paragraph(value: string | null | undefined): string {
  if (!value) return '';
  return escapeHtml(value).replace(/\r?\n/g, '<br />');
}

function row(label: string, valueHtml: string): string {
  if (!valueHtml) return '';
  return `
        <div class="info-card">
          <div class="info-card-title">${label}</div>
          <p class="info-card-value">${valueHtml}</p>
        </div>`;
}

export function enterpriseInquiryNotificationTemplate(d: EnterpriseInquiryNotificationData): string {
  const content = `
      <div class="body">
        <h1 class="greeting">New Enterprise inquiry</h1>
        <p class="text">
          A request for an Enterprise assessment arrived from the website. Reference
          <strong style="font-family: monospace;">${escapeHtml(d.reference)}</strong>. Reply to the requester
          by e-mail; nothing is stored on the platform.
        </p>
        ${row('Name', escapeHtml(d.name))}
        ${row('E-mail', escapeHtml(d.email))}
        ${row('Company', escapeHtml(d.company))}
        ${row('What they are building', paragraph(d.building))}
        ${row('Current stack', paragraph(d.stack))}
        ${row('Projects', escapeHtml(choiceLabel('projects', d.projects)))}
        ${row('Database size', escapeHtml(choiceLabel('databaseSize', d.databaseSize)))}
        ${row('API requests', escapeHtml(choiceLabel('apiRequests', d.apiRequests)))}
        ${row('Monthly active users', escapeHtml(choiceLabel('monthlyActiveUsers', d.monthlyActiveUsers)))}
        ${row('Wants to start', escapeHtml(choiceLabel('startWhen', d.startWhen)))}
        ${row('Compliance or region needs', paragraph(d.compliance))}

        <p class="text" style="text-align: center; font-size: 13px; color: #94a3b8;">
          Received ${escapeHtml(d.receivedAt)}
        </p>
      </div>`;
  return baseLayout(content);
}

export function enterpriseInquiryReceivedTemplate(d: EnterpriseInquiryReceivedData, locale = 'en'): string {
  const t = mailText(locale, 'enterprise.received');
  const content = `
      <div class="body">
        <h1 class="greeting">${t('title')}</h1>
        <p class="text">
          ${t('intro')}
        </p>
        ${row(t('reference'), `<span style="font-family: monospace;">${escapeHtml(d.reference)}</span>`)}
        <div class="info-card">
          <div class="info-card-title">${mailText(locale, 'common')('whatNext')}</div>
          <p class="info-card-value">
            ${t('next')}
          </p>
        </div>
        <p class="text" style="font-size: 13px; color: #64748b;">
          ${t('ignore')}
        </p>
      </div>`;
  return baseLayout(content, '', locale);
}
