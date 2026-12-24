import { uiLocale } from '@/lib/format';

// Its own module: the console formats money too, and must not pull in the customer cost panel
// (and with it that panel's message namespace).
/** Dollars with two decimals in the language of the interface; tiny non-zero amounts read "< $0.01" instead of "$0.00". */
export function formatUsd(n: number): string {
  const dollars = (v: number) => new Intl.NumberFormat(uiLocale(), { style: 'currency', currency: 'USD' }).format(v);
  return n > 0 && n < 0.005 ? `<\u00a0${dollars(0.01)}` : dollars(n);
}
