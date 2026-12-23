import { getLocale } from '@basefyio/i18n';
import { formatFigure } from '../../billing/plan-enforcement.rules';

/**
 * Dates, money and figures inside a mail. English mails keep the form each of them always had;
 * the other languages use `Intl`. Times are UTC and say so. Prices stay in USD.
 */
const intl = (locale: string) => getLocale(locale)?.intl ?? 'en';

const DAY = { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' } as const;
const DAY_AND_TIME = { ...DAY, hour: '2-digit', minute: '2-digit', timeZoneName: 'short' } as const;

export function mailDateTime(locale: string, date: Date, english: (d: Date) => string): string {
  return locale === 'en' ? english(date) : new Intl.DateTimeFormat(intl(locale), DAY_AND_TIME).format(date);
}

/** `day` is `YYYY-MM-DD`; anything else is returned as it came. */
export function mailDay(locale: string, day: string): string {
  if (locale === 'en' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return day;
  return new Intl.DateTimeFormat(intl(locale), DAY).format(new Date(`${day}T00:00:00Z`));
}

/** `amount` is `20.00 USD`; anything else is returned as it came. */
export function mailMoney(locale: string, amount: string): string {
  const m = /^(\d+(?:\.\d+)?) ([A-Z]{3})$/.exec(amount);
  if (locale === 'en' || !m) return amount;
  return new Intl.NumberFormat(intl(locale), { style: 'currency', currency: m[2] }).format(Number(m[1]));
}

/** 12.5 → `12.5%`. */
export function mailPercent(locale: string, value: number): string {
  return new Intl.NumberFormat(intl(locale), { style: 'percent', maximumFractionDigits: 1 }).format(value / 100);
}

/** A plan figure: a count, or bytes in the unit `formatFigure` picks. */
export function mailFigure(locale: string, value: number, unit: 'count' | 'bytes'): string {
  const english = formatFigure(String(value), unit);
  if (locale === 'en') return english;
  if (unit === 'count') return new Intl.NumberFormat(intl(locale)).format(value);
  const [n, name] = english.split(' ');
  const unitOf: Record<string, string> = { GB: 'gigabyte', MB: 'megabyte', bytes: 'byte' };
  return new Intl.NumberFormat(intl(locale), { style: 'unit', unit: unitOf[name], unitDisplay: name === 'bytes' ? 'long' : 'short' }).format(Number(n));
}
