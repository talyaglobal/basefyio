/**
 * Default plan numbers, copied from apps/platform-api/src/modules/billing/default-plans.ts
 * (Free: 5 projects, 1 GB database, 2 GB storage, 50,000 MAU; Pro: $25/month; Business: $99/month).
 * Limits are editable in the console, so public copy says "default". TODO(owner): confirm
 * these still match the live public plans before each release.
 */
export const PLAN_FACTS = {
  free: "Free plan (default limits): 5 projects, 1 GB database, 2 GB file storage, 50,000 monthly active users, $0.",
  pro: "Pro: $25 per month, a dedicated database with 1 GB memory per project, up to 16 GB database size and daily backups.",
  business: "Business: $99 per month, 64 GB database size, dedicated storage, priority support.",
} as const;

export const PLAN_FACT_LINE = `${PLAN_FACTS.free} Paid plans start at $25 per month (Pro).`;
