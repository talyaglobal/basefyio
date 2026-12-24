import { formatFixed } from '@/lib/billing-format';
import { formatNumber } from '@/lib/format';
import type { PublicLaunchPricing } from '@/lib/types';

/** A plan row as /api/billing/plans returns it (prices in cents, sizes in bytes, possibly as strings). */
export interface DisplayPlan {
  name: string;
  displayName: string;
  priceMonthly: number;
  maxProjects?: number | null;
  maxDbSizeBytes?: number | string | null;
  maxStorageBytes?: number | string | null;
  maxApiRequests?: number | null;
  maxBandwidthBytes?: number | string | null;
  maxMau?: number | null;
}

/** The plan names the interface writes itself. They are never translated: messages take them as an argument. */
export const PLAN_NAME = { free: 'Free', enterprise: 'Enterprise' } as const;

const GB = 1024 * 1024 * 1024;

/** A size cap in GB, or MB below one GB; null for no cap. */
export function formatLimitBytes(v: number | string | null | undefined): string | null {
  if (v === null || v === undefined) return null;
  const gb = Number(v) / GB;
  if (gb >= 1) return `${formatFixed(gb, Number.isInteger(gb) ? 0 : 1)} GB`;
  return `${Math.max(1, Math.round(Number(v) / (1024 * 1024)))} MB`;
}

const count = (v: number | null | undefined) => (v === null || v === undefined ? null : formatNumber(v));

/** The limits of a plan card, keys of `common.planOption.limit`. */
export type PlanLimitKey = 'projects' | 'database' | 'storage' | 'requests' | 'bandwidth' | 'mau';

/** The same six limits, in the same order, as the website's pricing cards; null for a limit the plan does not have. */
export function planLimitRows(p: DisplayPlan): Array<[PlanLimitKey, string | null]> {
  return [
    ['projects', count(p.maxProjects)],
    ['database', formatLimitBytes(p.maxDbSizeBytes)],
    ['storage', formatLimitBytes(p.maxStorageBytes)],
    ['requests', count(p.maxApiRequests)],
    ['bandwidth', formatLimitBytes(p.maxBandwidthBytes)],
    ['mau', count(p.maxMau)],
  ];
}

export type { PublicLaunchPricing };
