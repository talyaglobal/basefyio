import { createTranslator } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import billing from '../../messages/en/billing.json';
import costs from '../../messages/en/costs.json';
import errors from '../../messages/en/errors.json';
import type { DowngradePreview, PlanLimitFinding } from '@/lib/api';
import { messageFallback } from '@/lib/i18n/config';
import { setUiLocale, uiLocale } from '@/lib/format';
import { costLineText, downgradeStepText, overLimitValues, planLimitAmounts, planLimitText, planMoveText, studentResultText } from '@/lib/i18n/billing-text';
import { errorText } from '@/lib/i18n/error-text';
import { serverErrorLoader } from '@/lib/i18n/server-errors';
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

describe('answers the server used to write itself', () => {
  const tChange = make({ billing }, 'billing.change') as Translator<'billing.change'>;
  const tStudent = make({ billing }, 'billing.student') as Translator<'billing.student'>;

  it('says when the smaller plan starts', () => {
    expect(planMoveText({ scheduled: true, effectiveAt: '2026-12-31T23:30:00.000Z' }, 'Free', tChange)).toBe(
      'You move to the Free plan on Dec 31, 2026. Until then you keep your current plan.',
    );
    expect(planMoveText({ scheduled: true, effectiveAt: null }, 'Free', tChange)).toBe('You move to the Free plan when the period you paid for ends.');
    expect(planMoveText({}, 'Free', tChange)).toBe('You are now on the Free plan.');
  });

  it('reads the student answers by their code, and keeps the sentence of a server without one', () => {
    onError.mockClear();
    const say = (messageCode?: string) => studentResultText({ message: 'SERVER SENTENCE', messageCode, discountPercent: 90 }, 'a@uni.edu', tStudent);
    expect(say('CODE_SENT')).toBe('We sent a 6-digit code to a@uni.edu.');
    expect(say('VERIFIED')).toBe('Verified. The 90% education discount applies to your subscription.');
    expect(say('BRAND_NEW')).toBe('SERVER SENTENCE');
    expect(say()).toBe('SERVER SENTENCE');
    expect(onError).not.toHaveBeenCalled();
  });

  it('tells a small overrun apart from the limit', () => {
    const GB = 1024 ** 3;
    expect(planLimitAmounts({ unit: 'bytes', current: String(Math.round(8.02 * GB)), limit: String(8 * GB) } as PlanLimitFinding)).toEqual({ current: '8.02 GB', limit: '8.00 GB' });
  });
});

describe('a refused move to a smaller plan', () => {
  const GB = 1024 ** 3;
  const limits = [
    { resource: 'projects', label: 'Projects', unit: 'count', current: '1234', limit: '5', hint: 'H' },
    { resource: 'storage', label: 'File storage', unit: 'bytes', current: String(3.5 * GB), limit: String(GB), hint: 'H' },
  ];
  const tErrors = make({ errors }, 'errors') as Translator<'errors'>;
  const refused = (code: string, details?: object) => Object.assign(new Error('SERVER SENTENCE'), { code, details });
  const say = async (locale: string, err: Error) => {
    const file = async (name: string) => (await import(`../../messages/${locale}/${name}.json`)).default;
    vi.stubGlobal('document', {}); // on a server every number is English
    setUiLocale(locale);
    await serverErrorLoader(locale as never, async () => ({ default: await file('serverErrors') }) as never)();
    const tDowngrade = createTranslator({ locale, messages: { billing: await file('billing') }, namespace: 'billing.downgrade' } as never) as unknown as Translator<'billing.downgrade'>;
    return errorText(err, tErrors, { values: overLimitValues(err, tDowngrade) });
  };
  afterEach(() => {
    setUiLocale('en');
    vi.unstubAllGlobals();
  });

  it('names every limit in the way, as the dialog does', async () => {
    expect(await say('en', refused('over_plan_limits', { plan: 'Pro', limits }))).toBe('Reduce your usage to the Pro limits first. Projects: 1,234 of 5; File storage: 3.5 GB of 1.0 GB.');
    expect(await say('en', refused('over_free_limits', { limits: [limits[0]] }))).toBe('Reduce your usage to the Free plan limits first. Projects: 1,234 of 5.');
  });

  it.each(['tr', 'es', 'pt-BR', 'fr', 'de', 'ru', 'zh-Hans', 'ja', 'ko', 'hi', 'id'])('%s: in the language and with the numbers of the page', async (locale) => {
    const { downgrade } = (await import(`../../messages/${locale}/billing.json`)).default;
    for (const code of ['over_plan_limits', 'over_free_limits']) {
      const text = await say(locale, refused(code, { plan: 'Pro', limits }));
      expect(text).toContain(downgrade.limit.projects);
      expect(text).toContain(downgrade.limit.storage);
      expect(text).toContain(new Intl.NumberFormat(uiLocale()).format(1234));
      expect(text).toContain(new Intl.NumberFormat(uiLocale(), { minimumFractionDigits: 1 }).format(3.5));
      expect(text).not.toMatch(/SERVER|File storage/);
    }
  });

  it('shows the sentence of an API that does not send the limits, and leaves other errors alone', async () => {
    expect(await say('de', refused('over_plan_limits', { plan: 'Pro' }))).toBe('SERVER SENTENCE');
    expect(await say('de', refused('over_free_limits'))).toBe('SERVER SENTENCE');
    for (const err of [undefined, null, new Error('x'), refused('x', { limits: [] }), refused('x', { limits: 5 })]) expect(overLimitValues(err, t)).toBeUndefined();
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
