import { formatBytes } from '@/lib/format';

/** Where the pricing and limits are explained in full. */
export const PRICING_DOCS_URL = `${process.env.NEXT_PUBLIC_DOCS_URL || 'https://basefyio.com'}/docs/pricing-and-limits`;

/**
 * The way to limits above the Enterprise starting limits: the website's assessment form
 * (/enterprise). The plan itself is chosen in Billing like any other.
 */
export const ENTERPRISE_CONTACT_HREF = `${(process.env.NEXT_PUBLIC_SITE_URL || 'https://basefyio.com').replace(/\/+$/, '')}/enterprise`;

/** The plan limits whose enforcement root can roll out per metric (off | warn | enforce). */
export type EnforcedMetric = 'api_requests' | 'egress' | 'mau' | 'db_size';
export type EnforcementMode = 'off' | 'warn' | 'enforce';

/** What is refused once a metric is past its limit plus the 10% grace, in enforce mode. */
export function blockedSentence(metric: EnforcedMetric): string {
  switch (metric) {
    case 'api_requests':
      return 'API requests are refused (HTTP 429) until the counter resets on the 1st (UTC).';
    case 'egress':
      return 'Requests are refused (HTTP 429) until the counter resets on the 1st (UTC).';
    case 'mau':
      return 'New sign-ups to your projects are refused (HTTP 402); existing users keep signing in.';
    case 'db_size':
      return 'Writes that add data are refused (HTTP 402); reading and deleting still work.';
  }
}

const METRIC_NAME: Record<EnforcedMetric, string> = {
  api_requests: 'API requests',
  egress: 'Egress',
  mau: 'Monthly active users',
  db_size: 'Database size',
};

/**
 * Exactly what a limit does today, by its rollout mode (verified against
 * plan-enforcement.rules.ts in platform-api): `warn` and `off` never refuse
 * anything; `enforce` refuses past the limit plus a 10% grace and mails the
 * owners at 80% and 100%. Legacy plans and limits left empty are never enforced.
 */
export function enforcementSentence(metric: EnforcedMetric, mode: EnforcementMode): string {
  const name = METRIC_NAME[metric];
  if (mode === 'enforce') {
    const what = blockedSentence(metric);
    return `${name}: enforced. Owners are mailed at 80% and 100%; past the limit plus a 10% grace, ${what.charAt(0).toLowerCase()}${what.slice(1)}`;
  }
  return `${name}: counted and shown against the limit; not refused at present.`;
}

export interface PlanLimits {
  name: string;
  displayName: string;
  /** Bytes as a string or number (the API sends BigInt as a string); null = no cap. */
  maxDbSizeBytes?: string | number | null;
  maxStorageBytes?: string | number | null;
  /** null = no cap. */
  maxProjects?: number | null;
  priceMonthly?: number;
}

/**
 * True when the organization already holds its plan's maximum number of projects,
 * judged from the same team usage row the server's quota check reads. Unknown
 * inputs never block: the server stays the authority (it answers 402).
 */
export function projectLimitReached(
  projectCount: number | null | undefined,
  plan: PlanLimits | null | undefined,
): boolean {
  if (typeof projectCount !== 'number' || !plan) return false;
  const max = plan.maxProjects;
  return typeof max === 'number' && projectCount >= max;
}

/** The byte size of a limit; null only when the plan has no cap. */
export function limitSize(bytes: string | number | null | undefined): string | null {
  if (bytes === null || bytes === undefined) return null;
  const n = Number(bytes);
  return Number.isFinite(n) ? formatBytes(n) : null;
}

/**
 * The limits of the organization's plan, or null when they are not known (a custom plan
 * the public list does not carry). Legacy is the plan with no caps. Never guesses.
 */
export function resolvePlanLimits(
  planName: string | null | undefined,
  publicPlans: PlanLimits[],
): PlanLimits | null {
  if (!planName) return null;
  const found = publicPlans.find((p) => p.name === planName);
  if (found) return found;
  if (planName === 'legacy') {
    return { name: 'legacy', displayName: 'Legacy', maxDbSizeBytes: null, maxStorageBytes: null };
  }
  return null;
}
