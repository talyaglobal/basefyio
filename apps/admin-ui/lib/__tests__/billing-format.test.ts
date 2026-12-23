import { describe, expect, it } from 'vitest';
import { formatFixed, formatPlanPrice, formatUsageSize } from '@/lib/billing-format';
import { formatMoney, invoiceStatusKey } from '@/lib/billing-summary';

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

it('knows the invoice states whatever their case, and leaves a new one to the server', () => {
  expect(['paid', 'PAID', 'Payment_Failed', 'void', '', 'in_review'].map(invoiceStatusKey)).toEqual(['paid', 'paid', 'payment_failed', 'void', 'unknown', null]);
});
