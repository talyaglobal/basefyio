// The Launch pricing card's form logic, kept apart from the component so it can be tested.
// Mirrors the server's rules (platform-api modules/billing/launch-pricing.service.ts).
import type { LaunchPricingSettings } from './types';

export const LAUNCH_PRICING_MAX_USD = 100_000;

export interface LaunchPricingDraft {
  /** `YYYY-MM-DDTHH:mm[:ss]` as a datetime-local input holds it, read as UTC. */
  endsAtUtc: string;
  noEndDate: boolean;
  proRegularUsd: string;
  enterpriseLaunchFromUsd: string;
  enterpriseRegularFromUsd: string;
}

export type LaunchPricingErrors = Partial<Record<keyof LaunchPricingSettings, string>>;

const PRICE_FIELDS = ['proRegularUsd', 'enterpriseLaunchFromUsd', 'enterpriseRegularFromUsd'] as const;

/** An ISO time as the UTC value of a datetime-local input (seconds kept). */
export function isoToUtcInput(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 19);
}

/** The datetime-local value, read as UTC, as an ISO time; null when it is not a full date and time. */
export function utcInputToIso(value: string): string | null {
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(:\d{2})?$/.exec(value.trim());
  if (!m) return null;
  const d = new Date(`${m[1]}${m[2] ?? ':00'}Z`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export function draftFromSettings(s: LaunchPricingSettings): LaunchPricingDraft {
  return {
    endsAtUtc: isoToUtcInput(s.endsAt),
    noEndDate: s.endsAt === null,
    proRegularUsd: String(s.proRegularUsd),
    enterpriseLaunchFromUsd: String(s.enterpriseLaunchFromUsd),
    enterpriseRegularFromUsd: String(s.enterpriseRegularFromUsd),
  };
}

/** The draft as the PUT body, or the sentence per field the form shows. */
export function validateLaunchPricingDraft(
  draft: LaunchPricingDraft,
  now: Date = new Date(),
): { value: LaunchPricingSettings | null; errors: LaunchPricingErrors } {
  const errors: LaunchPricingErrors = {};
  let endsAt: string | null = null;
  if (!draft.noEndDate) {
    const iso = utcInputToIso(draft.endsAtUtc);
    if (!iso) errors.endsAt = 'Enter a date and time (UTC), or tick No end date.';
    else if (new Date(iso).getTime() <= now.getTime()) errors.endsAt = 'The end date must be in the future.';
    else endsAt = iso;
  }
  const prices: Partial<Record<(typeof PRICE_FIELDS)[number], number>> = {};
  for (const f of PRICE_FIELDS) {
    const raw = draft[f].trim();
    const n = /^\d+$/.test(raw) ? Number(raw) : NaN;
    if (!Number.isInteger(n) || n <= 0 || n > LAUNCH_PRICING_MAX_USD) {
      errors[f] = `Enter a whole number of USD from 1 to ${LAUNCH_PRICING_MAX_USD.toLocaleString('en-US')}.`;
    } else prices[f] = n;
  }
  if (Object.keys(errors).length) return { value: null, errors };
  return {
    value: {
      endsAt,
      proRegularUsd: prices.proRegularUsd!,
      enterpriseLaunchFromUsd: prices.enterpriseLaunchFromUsd!,
      enterpriseRegularFromUsd: prices.enterpriseRegularFromUsd!,
    },
    errors,
  };
}

/** The server's per-field `details` (400 validation_failed) as form errors; other keys are dropped. */
export function serverErrorsToForm(details: unknown): LaunchPricingErrors {
  if (!details || typeof details !== 'object') return {};
  const out: LaunchPricingErrors = {};
  for (const key of ['endsAt', ...PRICE_FIELDS] as const) {
    const v = (details as Record<string, unknown>)[key];
    if (typeof v === 'string') out[key] = v;
  }
  return out;
}
