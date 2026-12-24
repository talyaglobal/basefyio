import { createTranslator } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';
import billing from '../../messages/en/billing.json';
import costs from '../../messages/en/costs.json';
import type { DowngradePreview, PlanLimitFinding } from '@/lib/api';
import { messageFallback } from '@/lib/i18n/config';
import { costLineText, downgradeStepText, planLimitText } from '@/lib/i18n/billing-text';
import type { Translator } from '@/lib/i18n/translator';
import type { CustomerCostLine } from '@/lib/types';

const onError = vi.fn();
const make = (messages: object, namespace: string) =>
  createTranslator({ locale: 'en', messages, namespace, onError, getMessageFallback: messageFallback } as never) as unknown;
const t = make({ billing }, 'billing.downgrade') as Translator<'billing.downgrade'>;
const tCosts = make({ costs }, 'costs') as Translator<'costs'>;

const preview = {
  currentPlan: { name: 'pro', displayName: 'Pro' },
  targetPlan: { name: 'free', displayName: 'Free' },
  currency: 'usd',
  outstanding: { total: 2000 },
  effectiveAt: '2026-12-31T23:30:00.000Z',
} as DowngradePreview;
const step = (key: string, detailCode?: string) =>
  downgradeStepText({ key, title: 'SERVER TITLE', status: 'pending', detail: 'SERVER DETAIL', detailCode } as DowngradePreview['steps'][number], preview, t);

describe('the move to Free', () => {
  it('writes every step from the catalog', () => {
    expect(step('pay', 'CHARGED_FIRST')).toEqual({ title: 'Pay outstanding invoices', detail: expect.stringMatching(/^\$20(\.00)? is charged to your default card first\.$/) });
    expect(step('pay', 'NOTHING_OUTSTANDING').detail).toBe('Nothing is outstanding.');
    expect(step('pay', 'CARD_NEEDED').detail).toBe('Add a card to pay the outstanding balance.');
    expect(step('limits', 'REDUCE_FIRST')).toEqual({ title: 'Fit within the Free plan limits', detail: 'Reduce these first:' });
    expect(step('limits', 'USAGE_FITS').detail).toBe('Your usage fits the Free plan.');
    expect(step('switch', 'AFTER_PERIOD')).toEqual({
      title: 'Switch to Free',
      detail: 'Your plan stays Pro until Dec 31, 2026, then moves to Free. The remaining days are not refunded.',
    });
    expect(step('switch', 'RIGHT_AWAY').detail).toBe('Your plan moves to Free right away.');
    expect(onError).not.toHaveBeenCalled();
  });

  it('shows what the server wrote for a step or a code it does not know, and for an older server', () => {
    expect(step('refund', 'BRAND_NEW')).toEqual({ title: 'SERVER TITLE', detail: 'SERVER DETAIL' });
    expect(step('pay').detail).toBe('SERVER DETAIL');
    const pay = { key: 'pay', title: 'T', status: 'pending', detail: 'SERVER DETAIL', detailCode: 'CHARGED_FIRST' } as DowngradePreview['steps'][number];
    expect(downgradeStepText(pay, {} as DowngradePreview, t)).toEqual({ title: 'Pay outstanding invoices', detail: 'SERVER DETAIL' });
  });

  it('names a limit by its resource', () => {
    const limit = (resource: string) => planLimitText({ resource, label: 'SERVER', hint: 'HINT' } as PlanLimitFinding, t);
    expect(limit('mau')).toEqual({ label: 'Monthly active users', hint: 'Resets monthly. Sign-ins above the limit may be refused after the move.' });
    expect(limit('brand_new')).toEqual({ label: 'SERVER', hint: 'HINT' });
  });
});

describe('a line of the project costs', () => {
  const line = (over: object) => costLineText({ label: 'SERVER', detail: 'SERVER 2 GB', quantity: 1, unit: 'GB', ...over } as CustomerCostLine, { computeTier: 'Micro' }, tCosts);
  it('is named by its key; a size stays as sent', () => {
    expect(line({ key: 'compute', unit: 'hours', quantity: 1234.4 })).toEqual({ label: 'Compute', detail: 'Micro · 1,234 h' });
    expect(line({ key: 'api_requests', unit: 'requests', quantity: 1 })).toEqual({ label: 'API requests', detail: '1 requests' });
    expect(line({ key: 'database' })).toEqual({ label: 'Database storage', detail: 'SERVER 2 GB' });
    expect(line({ key: 'gpu' })).toEqual({ label: 'SERVER', detail: 'SERVER 2 GB' });
  });
});
