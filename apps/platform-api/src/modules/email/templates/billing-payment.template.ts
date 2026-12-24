import { baseLayout, ctaButton } from './base.template';
import { mailDay, mailMoney } from '../i18n/mail-format';
import { mailText } from '../i18n/mail-text';

/**
 * Billing mail to an organization's owners: a renewal payment failed (one per
 * failed attempt), and the account was frozen after the grace period.
 */

export function paymentFailedTemplate(data: {
  teamName: string;
  planName: string;
  amount: string;
  /** The bank asked the cardholder to confirm the payment (3-D Secure). */
  actionRequired: boolean;
  /** YYYY-MM-DD the account freezes if still unpaid; omitted when unknown or past. */
  freezeOn?: string;
  /** The first upgrade of an organization on Free: it stays on Free when this is not paid. */
  firstUpgrade?: boolean;
  billingUrl: string;
}, locale = 'en'): string {
  const common = mailText(locale, 'common');
  const t = mailText(locale, 'billing.paymentFailed');
  const confirm = mailText(locale, 'billing.confirmPayment');
  const content = `
      <div class="body">
        <div style="text-align: center;">
          <div class="icon-circle icon-purple">&#9888;</div>
        </div>
        <h1 class="greeting">${data.actionRequired ? confirm('title') : t('title')}</h1>
        <p class="text">
          ${data.firstUpgrade
            ? t('introUpgrade', { amount: mailMoney(locale, data.amount), team: data.teamName })
            : t('intro', { amount: mailMoney(locale, data.amount), plan: data.planName, team: data.teamName })}
        </p>

        <div class="info-card">
          <div class="info-card-title">${common('whatToDo')}</div>
          <div class="info-card-value" style="font-size: 15px; font-weight: 500;">${data.actionRequired ? confirm('reason') : t('reason')}</div>
        </div>

        <p class="text">${data.firstUpgrade ? t('upgradeCancelled') : data.freezeOn ? t('freezeOn', { date: mailDay(locale, data.freezeOn) }) : t('freeze')}</p>

        ${ctaButton(data.billingUrl, data.actionRequired ? confirm('submit') : common('openBilling'))}

        <div class="divider"></div>

        <p class="text" style="font-size: 13px; color: #94a3b8;">
          ${common('ownerReason')}
        </p>
      </div>`;
  return baseLayout(content, '', locale);
}

export function accountFrozenTemplate(data: { teamName: string; planName: string; billingUrl: string }, locale = 'en'): string {
  const common = mailText(locale, 'common');
  const t = mailText(locale, 'billing.frozen');
  const content = `
      <div class="body">
        <div style="text-align: center;">
          <div class="icon-circle icon-purple">&#9888;</div>
        </div>
        <h1 class="greeting">${t('title', { team: data.teamName })}</h1>
        <p class="text">
          ${t('intro', { plan: data.planName })}
        </p>

        <div class="info-card">
          <div class="info-card-title">${common('whatToDo')}</div>
          <div class="info-card-value" style="font-size: 15px; font-weight: 500;">
            ${t('whatToDo')}
          </div>
        </div>

        ${ctaButton(data.billingUrl, t('submit'))}

        <div class="divider"></div>

        <p class="text" style="font-size: 13px; color: #94a3b8;">
          ${common('ownerReason')}
        </p>
      </div>`;
  return baseLayout(content, '', locale);
}
