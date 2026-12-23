import { baseLayout, ctaButton } from './base.template';
import { escapeHtml } from '../html-to-text';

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
}): string {
  const reason = data.actionRequired
    ? 'Your bank asked you to confirm this payment before it can go through. Open Billing and pay again to confirm it, or add a different card.'
    : 'Your card was declined or could not be charged. Check the card, or add a different one, and pay again from Billing.';
  const freeze = data.firstUpgrade
    ? 'We retry the card for up to three days. If the payment does not go through, the upgrade is cancelled and the organization stays on the Free plan.'
    : data.freezeOn
    ? `If it stays unpaid, the organization is frozen on <strong>${escapeHtml(data.freezeOn)}</strong>. We retry the card automatically until then.`
    : 'If it stays unpaid, the organization is frozen. We retry the card automatically until then.';
  const content = `
      <div class="body">
        <div style="text-align: center;">
          <div class="icon-circle icon-purple">&#9888;</div>
        </div>
        <h1 class="greeting">${data.actionRequired ? 'Action needed: confirm your payment' : 'Your payment failed'}</h1>
        <p class="text">
          We could not collect <strong>${escapeHtml(data.amount)}</strong> ${data.firstUpgrade ? 'for the upgrade' : `for the ${escapeHtml(data.planName)} plan`} of
          <strong>${escapeHtml(data.teamName)}</strong>.
        </p>

        <div class="info-card">
          <div class="info-card-title">What to do</div>
          <div class="info-card-value" style="font-size: 15px; font-weight: 500;">${reason}</div>
        </div>

        <p class="text">${freeze} Nothing is deleted.</p>

        ${ctaButton(data.billingUrl, data.actionRequired ? 'Confirm payment' : 'Open Billing')}

        <div class="divider"></div>

        <p class="text" style="font-size: 13px; color: #94a3b8;">
          You are getting this because you are an owner of this organization on basefyio.
        </p>
      </div>`;
  return baseLayout(content);
}

export function accountFrozenTemplate(data: { teamName: string; planName: string; billingUrl: string }): string {
  const content = `
      <div class="body">
        <div style="text-align: center;">
          <div class="icon-circle icon-purple">&#9888;</div>
        </div>
        <h1 class="greeting">${escapeHtml(data.teamName)} is frozen</h1>
        <p class="text">
          The payment for the ${escapeHtml(data.planName)} plan stayed unpaid after the grace period, so the
          organization is frozen. Nothing is deleted.
        </p>

        <div class="info-card">
          <div class="info-card-title">What to do</div>
          <div class="info-card-value" style="font-size: 15px; font-weight: 500;">
            Open Billing and pay the outstanding amount. The organization is active again as soon as the payment goes through.
          </div>
        </div>

        ${ctaButton(data.billingUrl, 'Pay now')}

        <div class="divider"></div>

        <p class="text" style="font-size: 13px; color: #94a3b8;">
          You are getting this because you are an owner of this organization on basefyio.
        </p>
      </div>`;
  return baseLayout(content);
}
