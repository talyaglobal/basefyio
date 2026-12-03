/**
 * Custom domains are a paid add-on: paid plans and Enterprise only. A plan's `features` JSON can say
 * `customDomains: true|false` to override the rule either way; `enterprise: true` counts as Enterprise.
 * A team without a subscription is on Free.
 */
export const CUSTOM_DOMAIN_PLAN_NAMES = ['pro', 'business', 'enterprise'];

export const CUSTOM_DOMAIN_PLAN_MESSAGE =
  'Custom domains are available on paid plans. Upgrade your team plan under Billing to add one.';

export interface GatePlan {
  name: string;
  priceMonthly?: number | null;
  features?: unknown;
}

export function planAllowsCustomDomains(plan: GatePlan | null | undefined): boolean {
  if (!plan) return false;
  const features =
    plan.features && typeof plan.features === 'object' && !Array.isArray(plan.features)
      ? (plan.features as Record<string, unknown>)
      : {};
  if (features.customDomains === true) return true;
  if (features.customDomains === false) return false;
  if (features.enterprise === true) return true;
  if (CUSTOM_DOMAIN_PLAN_NAMES.includes(String(plan.name).toLowerCase())) return true;
  return (plan.priceMonthly ?? 0) > 0;
}
