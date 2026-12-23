// Its own module: the console formats money too, and must not pull in the customer cost panel
// (and with it that panel's message namespace).
/** Dollars with two decimals; tiny non-zero amounts read "< $0.01" instead of "$0.00". */
export function formatUsd(n: number): string {
  if (n > 0 && n < 0.005) return '< $0.01';
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(n);
}
