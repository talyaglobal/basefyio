import { baseLayout, ctaButton } from './base.template';
import { escapeHtml } from '../html-to-text';

/**
 * Careers mails. Everything an applicant typed is untrusted: every value goes through
 * `escapeHtml` here, links are drawn only for http(s) addresses, and nothing is attached.
 */

export interface JobApplicationNotificationData {
  role: string;
  reference: string;
  fullName: string;
  email: string;
  location: string;
  phone?: string | null;
  githubUrl?: string | null;
  linkedinUrl?: string | null;
  websiteUrl?: string | null;
  talentPoolConsent: boolean;
  receivedAt: string;
  /** Root console page of the application (trusted, built by the server). */
  consoleUrl: string;
}

export interface JobApplicationReceivedData {
  fullName: string;
  role: string;
  reference: string;
  /** Applicant privacy notice (trusted, built by the server). */
  privacyUrl: string;
}

/** The three lines the form shows under "What happens next"; the mail repeats them. */
export const WHAT_HAPPENS_NEXT: readonly string[] = [
  'A person on the team reads your application. Nothing is screened out automatically.',
  'If it fits, we invite you to a conversation with someone you would work with.',
  'Either way, we write to you with our answer.',
];

/** A value fit for a subject line: no line breaks, no control characters, bounded. */
export function oneLine(value: string, max = 120): string {
  // eslint-disable-next-line no-control-regex
  const flat = String(value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function link(url: string | null | undefined): string {
  if (!url) return '';
  const safe = /^https?:\/\//i.test(url) ? escapeHtml(url) : null;
  return safe
    ? `<a href="${safe}" target="_blank" rel="noopener noreferrer" style="word-break: break-all;">${safe}</a>`
    : escapeHtml(url);
}

function row(label: string, valueHtml: string): string {
  if (!valueHtml) return '';
  return `
        <div class="info-card">
          <div class="info-card-title">${label}</div>
          <p class="info-card-value">${valueHtml}</p>
        </div>`;
}

export function jobApplicationNotificationTemplate(d: JobApplicationNotificationData): string {
  const links = [d.githubUrl, d.linkedinUrl, d.websiteUrl].filter(Boolean).map((u) => link(u)).join('<br />');
  const content = `
      <div class="body">
        <h1 class="greeting">New job application</h1>
        <p class="text">
          A new application for <strong>${escapeHtml(d.role)}</strong> arrived. Reference
          <strong style="font-family: monospace;">${escapeHtml(d.reference)}</strong>. The CV and the answers are in the
          root console; they are not attached to this mail.
        </p>
        ${row('Name', escapeHtml(d.fullName))}
        ${row('E-mail', escapeHtml(d.email))}
        ${row('Based in', escapeHtml(d.location))}
        ${row('Phone', d.phone ? escapeHtml(d.phone) : '')}
        ${row('Links', links)}
        ${row('Talent pool', d.talentPoolConsent ? 'May be kept for future roles (consent given)' : 'This role only')}

        ${ctaButton(escapeHtml(d.consoleUrl), 'Open in the console')}

        <p class="text" style="text-align: center; font-size: 13px; color: #94a3b8;">
          Received ${escapeHtml(d.receivedAt)}
        </p>
      </div>`;
  return baseLayout(content);
}

export function jobApplicationReceivedTemplate(d: JobApplicationReceivedData): string {
  const next = WHAT_HAPPENS_NEXT.map((l) => `<li style="margin-bottom: 6px;">${escapeHtml(l)}</li>`).join('');
  const content = `
      <div class="body">
        <h1 class="greeting">Application received</h1>
        <p class="text">
          Hi <strong>${escapeHtml(d.fullName)}</strong>, thank you for applying for
          <strong>${escapeHtml(d.role)}</strong> at basefyio. This is your copy; you do not need to reply to it.
        </p>
        ${row('Your reference', `<span style="font-family: monospace;">${escapeHtml(d.reference)}</span>`)}
        <div class="info-card">
          <div class="info-card-title">What happens next</div>
          <ol style="margin: 0; padding-left: 18px; font-size: 14px; color: #475569;">${next}</ol>
        </div>
        <p class="text" style="font-size: 13px; color: #64748b;">
          How we handle your data, how long we keep it and how to ask us to delete it:
          <a href="${escapeHtml(d.privacyUrl)}" target="_blank" rel="noopener noreferrer">applicant privacy notice</a>.
          Quote your reference when you write to us.
        </p>
      </div>`;
  return baseLayout(content);
}
