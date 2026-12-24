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

/** Whole dollars from cents: 2000 -> "$20", 2050 -> "$20.50". */
export function formatPlanUsd(cents: number): string {
  const dollars = (cents || 0) / 100;
  return Number.isInteger(dollars) ? `$${dollars.toLocaleString('en-US')}` : `$${dollars.toFixed(2)}`;
}

export function formatLimitBytes(v: number | string | null | undefined): string {
  if (v === null || v === undefined) return 'No limit';
  const gb = Number(v) / GB;
  if (gb >= 1) return `${Number.isInteger(gb) ? gb : gb.toFixed(1)} GB`;
  return `${Math.max(1, Math.round(Number(v) / (1024 * 1024)))} MB`;
}

export function formatLimitCount(v: number | null | undefined): string {
  return v === null || v === undefined ? 'No limit' : v.toLocaleString('en-US');
}

/** The same six limits, in the same order, as the website's pricing cards. */
export function planLimitRows(p: DisplayPlan): Array<[string, string]> {
  return [
    ['Projects', formatLimitCount(p.maxProjects)],
    ['Database size', formatLimitBytes(p.maxDbSizeBytes)],
    ['File storage', formatLimitBytes(p.maxStorageBytes)],
    ['API requests per month', formatLimitCount(p.maxApiRequests)],
    ['Bandwidth per month', formatLimitBytes(p.maxBandwidthBytes)],
    ['Monthly active users', formatLimitCount(p.maxMau)],
  ];
}

export type { PublicLaunchPricing };
