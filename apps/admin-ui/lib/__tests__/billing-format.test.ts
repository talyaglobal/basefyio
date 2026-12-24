import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatCost, formatFixed, formatPlanPrice, formatRate, formatUsagePair, formatUsageSize } from '@/lib/billing-format';
import { formatMoney, invoiceStatusKey } from '@/lib/billing-summary';
import { setUiLocale } from '@/lib/format';

describe('billing amounts in English', () => {
  it('writes the sizes with one decimal, as they were written with toFixed', () => {
    for (let n = 1; n < 1024 ** 5 / 2; n = Math.ceil(n * 1.0137)) {
      const i = Math.floor(Math.log(n) / Math.log(1024));
      const before = `${(n / Math.pow(1024, i)).toFixed(1)} ${['B', 'KB', 'MB', 'GB', 'TB'][i]}`;
      if (formatUsageSize(n) !== before) expect(formatUsageSize(n), String(n)).toBe(before);
    }
    expect(formatUsageSize('5368709120')).toBe('5.0 GB');
    expect([null, 0, '0', ''].map(formatUsageSize)).toEqual(['0 B', '0 B', '0 B', '0 B']);
  });

  it('writes plan prices without a separator and without empty decimals', () => {
    expect([0, 2000, 2050, 1005, 100_000].map(formatPlanPrice)).toEqual(['$0', '$20', '$20.50', '$10.05', '$1000']);
    for (let cents = 0; cents < 300_000; cents += 7) {
      const before = `$${(cents / 100).toFixed(cents % 100 === 0 ? 0 : 2)}`;
      if (formatPlanPrice(cents) !== before) expect(formatPlanPrice(cents)).toBe(before);
    }
  });

  it('writes amounts with their own currency, credits with a minus', () => {
    expect(formatMoney(2500, 'usd')).toBe('$25.00');
    expect(formatMoney(100_000, 'usd')).toBe('$1,000.00');
    expect(formatMoney(-1235, 'usd')).toBe('-$12.35');
    expect(formatMoney(0, '')).toBe('$0.00');
    expect(formatMoney(2500, 'eur')).toBe('€25.00');
  });

  it('writes percentages with toFixed\'s rounding', () => {
    for (const n of [99.694, 99.995, 100, 1.005, 99.985]) expect(formatFixed(n, 2)).toBe(n.toFixed(2));
  });
});

describe('use against a limit', () => {
  const GB = 1024 ** 3;

  it('adds decimals only while two different sizes read the same', () => {
    expect(formatUsagePair(5 * GB, 8 * GB)).toEqual(['5.0 GB', '8.0 GB']);
    expect(formatUsagePair(8.02 * GB, 8 * GB)).toEqual(['8.02 GB', '8.00 GB']);
    expect(formatUsagePair(8.0004 * GB, 8 * GB)).toEqual(['8.0004 GB', '8.0000 GB']);
    expect(formatUsagePair(8 * GB, 8 * GB)).toEqual(['8.0 GB', '8.0 GB']);
  });

  it('ends for sizes no number of decimals tells apart, and without a limit', () => {
    expect(formatUsagePair(8 * GB + 1, 8 * GB)).toEqual(['8.000000 GB', '8.000000 GB']);
    expect(formatUsagePair(GB, null)).toEqual(['1.0 GB', null]);
    expect(formatUsagePair(0, 8 * GB)).toEqual(['0 B', '8.0 GB']);
  });
});

describe('usage costs', () => {
  afterEach(() => {
    setUiLocale('en');
    vi.unstubAllGlobals();
  });

  it('never shows a tiny amount as nothing, and keeps the decimals of a small rate', () => {
    expect([0, 0.0049, 0.005, 2.04].map(formatCost)).toEqual(['$0.00', '<\u00a0$0.01', '$0.01', '$2.04']);
    expect([0, 0.0036, 0.125, 2].map(formatRate)).toEqual([null, '$0.0036', '$0.125', '$2.00']);
  });

  it('writes them as the rest of the page does in another language', () => {
    vi.stubGlobal('document', { documentElement: { lang: 'de' } });
    setUiLocale('de');
    expect([formatCost(2.04), formatCost(0.001), formatRate(0.0036)]).toEqual(['2,04\u00a0$', '<\u00a00,01\u00a0$', '0,0036\u00a0$']);
  });
});

it('knows the invoice states whatever their case, and leaves a new one to the server', () => {
  expect(['paid', 'PAID', 'Payment_Failed', 'void', '', 'in_review'].map(invoiceStatusKey)).toEqual(['paid', 'paid', 'payment_failed', 'void', 'unknown', null]);
});
