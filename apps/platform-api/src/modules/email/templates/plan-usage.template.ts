import type { EnforcedMetric } from '../../billing/plan-enforcement.rules';
import { mailFigure } from '../i18n/mail-format';
import { mailText, raw } from '../i18n/mail-text';
import { baseLayout } from './base.template';

/**
 * The plan usage notice: an organization has used 80% or 100% of a limit that
 * is enforced. Says what the number is, what happens next, and what to do.
 */

const BUTTON =
  "display: inline-block; background-color: #2563eb; color: #ffffff; text-decoration: none; " +
  "padding: 14px 36px; border-radius: 10px; font-family: -apple-system, BlinkMacSystemFont, " +
  "'Segoe UI', Roboto, sans-serif; font-size: 15px; font-weight: 600; letter-spacing: 0.2px;";

const escape = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export interface PlanUsageData {
  teamName: string;
  planName: string;
  metric: EnforcedMetric | 'function_calls';
  unit: 'count' | 'bytes';
  current: number;
  limit: number;
  threshold: 80 | 100;
}

export function planUsageTemplate(data: PlanUsageData & { billingUrl: string }, locale = 'en'): string {
  const common = mailText(locale, 'common');
  const t = mailText(locale, 'billing.planUsage');
  const figures = {
    current: mailFigure(locale, data.current, data.unit),
    limit: mailFigure(locale, data.limit, data.unit),
    plan: raw(escape(data.planName)),
  };
  const content = `
      <div class="body">
        <div style="text-align: center;">
          <div class="icon-circle icon-purple">&#9888;</div>
        </div>
        <h1 class="greeting">${t(`title${data.threshold}`, { team: raw(escape(data.teamName)) })}</h1>
        <p class="text">
          ${t(`${data.metric}.figure`, figures)}
        </p>

        <div class="info-card">
          <div class="info-card-title">${common('whatNext')}</div>
          <div class="info-card-value" style="font-size: 15px; font-weight: 500;">${t(`${data.metric}.next${data.threshold}`)}</div>
        </div>

        <p class="text">
          ${t('upgrade')}
        </p>

        <div style="text-align: center; margin: 28px 0;">
          <a href="${data.billingUrl}" target="_blank" style="${BUTTON}">${common('openBilling')}</a>
        </div>

        <div class="divider"></div>

        <p class="text" style="font-size: 13px; color: #94a3b8;">
          ${t('reason')}
        </p>
      </div>`;
  return baseLayout(content, '', locale);
}
