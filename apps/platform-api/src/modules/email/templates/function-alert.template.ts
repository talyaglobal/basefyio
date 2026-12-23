import { escapeHtml } from '../html-to-text';
import { mailPercent } from '../i18n/mail-format';
import { mailText } from '../i18n/mail-text';
import { plainMail } from './two-factor.template';

/** What happened, in values: the words come from the catalog, in the language of each recipient. */
export type FunctionAlertMail =
  | { kind: 'errorRate'; fn: string; failed: number; calls: number; minutes: number; ratePct: number; thresholdPct: number }
  | { kind: 'recovered'; fn: string; failed: number; calls: number; minutes: number; thresholdPct: number }
  | { kind: 'scheduleFailed'; fn: string; schedule: string; attempts: number; error: string }
  | { kind: 'quota'; threshold: 80 | 100; used: number; limit: number }
  | { kind: 'test' };

/** Title and sentences as plain text. */
export function functionAlertText(alert: FunctionAlertMail, locale = 'en'): { title: string; lines: string[] } {
  const t = mailText(locale, `projects.functionAlert.${alert.kind}`).text;
  const percent = (n: number) => mailPercent(locale, n);
  switch (alert.kind) {
    case 'errorRate': {
      const { fn, failed, calls, minutes } = alert;
      const rate = percent(alert.ratePct);
      return {
        title: t('title', { function: fn, rate }),
        lines: [t('figure', { function: fn, failed, calls, minutes, rate, threshold: percent(alert.thresholdPct) }), t('meaning'), t('next')],
      };
    }
    case 'recovered': {
      const { fn, failed, calls, minutes } = alert;
      return {
        title: t('title', { function: fn }),
        lines: [t('figure', { function: fn, failed, calls, minutes, threshold: percent(alert.thresholdPct) })],
      };
    }
    case 'scheduleFailed':
      return {
        title: t('title', { function: alert.fn }),
        lines: [t('figure', { function: alert.fn, schedule: alert.schedule, attempts: alert.attempts, error: alert.error }), t('next')],
      };
    case 'quota':
      return {
        title: t(`title${alert.threshold}`),
        lines: [t('figure', { used: alert.used, limit: alert.limit, rate: percent(alert.threshold) }), t(`next${alert.threshold}`)],
      };
    case 'test':
      return { title: t('title'), lines: [t('text')] };
  }
}

export function functionAlertMail(alert: FunctionAlertMail, projectName: string, link: string, locale = 'en'): { subject: string; html: string } {
  const t = mailText(locale, 'projects.functionAlert');
  const { title, lines } = functionAlertText(alert, locale);
  const html = [
    `<p><strong>${escapeHtml(title)}</strong></p>`,
    `<p>${t('project', { project: projectName })}</p>`,
    ...lines.map((l) => `<p>${escapeHtml(l)}</p>`),
    link ? `<p><a href="${escapeHtml(link)}">${t('open')}</a></p>` : '',
    `<p style="color:#666">${t('reason')}</p>`,
  ].join('');
  return { subject: t.text('subject', { project: projectName, title }), html: plainMail(html, locale) };
}
