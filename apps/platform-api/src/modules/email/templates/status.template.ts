import type { IncidentView } from '../../platform-status/platform-status.types';
import { englishAttributes } from '../i18n/mail-locale';
import { mailDateTime } from '../i18n/mail-format';
import { mailText, raw } from '../i18n/mail-text';
import { baseLayout } from './base.template';

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** The confirmation of a subscription to the status page. */
export function statusConfirmMail(confirmUrl: string, locale = 'en'): { subject: string; html: string } {
  const t = mailText(locale, 'status.confirm');
  const html = baseLayout(
    `<div class="body"><h1 class="greeting">${t('title')}</h1>` +
      `<p class="text">${t('intro')}</p>` +
      `<p class="text"><a href="${confirmUrl}" style="display:inline-block;background:#2563eb;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none;font-weight:600">${t('submit')}</a></p>` +
      `<p class="text" style="color:#64748b;font-size:13px">${t('ignore')}</p></div>`,
    '',
    locale,
  );
  return { subject: t.text('subject'), html };
}

/** An incident opened, changed or was resolved. Its title, its updates and the component names are English in every mail. */
export function statusIncidentMail(
  incident: IncidentView,
  event: 'opened' | 'updated' | 'resolved',
  componentLabels: Record<string, string>,
  urls: { statusPage: string; unsubscribe: string },
  locale = 'en',
): { subject: string; html: string } {
  const t = mailText(locale, 'status.incident');
  const english = englishAttributes(locale);
  const latest = incident.updates[incident.updates.length - 1];
  const time = (iso: string) => mailDateTime(locale, new Date(iso), (d) => d.toUTCString());
  const facts = [
    `<strong>${t(`state.${incident.excludedFromSlo ? 'MAINTENANCE' : incident.status}`)}</strong>`,
    incident.impact !== 'NONE' && !incident.excludedFromSlo ? t(`impact.${incident.impact}`) : '',
    escapeHtml(incident.components.map((c) => componentLabels[c] ?? c).join(', ')),
  ];
  const html = baseLayout(
    `<div class="body"><h1 class="greeting">${t(`${event}.title`, { title: raw(escapeHtml(incident.title)) })}</h1>` +
      `<p class="text">${facts.filter(Boolean).join(' · ')}</p>` +
      (latest?.text ? `<p class="text"${english}>${escapeHtml(latest.text)}</p>` : '') +
      `<p class="text" style="color:#64748b;font-size:13px">${
        incident.resolvedAt
          ? t('startedResolved', { start: time(incident.startedAt), end: time(incident.resolvedAt) })
          : t('started', { start: time(incident.startedAt) })
      }</p>` +
      `<p class="text"><a href="${urls.statusPage}">${t('open')}</a></p>` +
      `<p class="text" style="color:#94a3b8;font-size:12px">${t('reason', { link: (words) => `<a href="${urls.unsubscribe}">${words}</a>` })}</p></div>`,
    '',
    locale,
  );
  return { subject: t.text(`${event}.subject`, { title: incident.title }), html };
}
