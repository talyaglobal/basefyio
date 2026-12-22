import { baseLayout } from './base.template';
import { escapeHtml } from '../html-to-text';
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

export function enterpriseInquiryReceivedTemplate(d: EnterpriseInquiryReceivedData): string {
  const content = `
      <div class="body">
        <h1 class="greeting">Request received</h1>
        <p class="text">
          Thank you. We received your request for a basefyio Enterprise assessment. This is your copy;
          you do not need to reply to it.
        </p>
        ${row('Your reference', `<span style="font-family: monospace;">${escapeHtml(d.reference)}</span>`)}
        <div class="info-card">
          <div class="info-card-title">What happens next</div>
          <p class="info-card-value">
            A person on our team reads your request and replies by e-mail, with questions about your
            workload or with a quote.
          </p>
        </div>
        <p class="text" style="font-size: 13px; color: #64748b;">
          If you did not send this request, you can ignore this mail. Quote your reference when you write to us.
        </p>
      </div>`;
  return baseLayout(content);
}
