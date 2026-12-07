import { type ClassValue, clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/**
 * Format an integer with comma thousand separators ("1,163,872").
 * Used everywhere row counts are surfaced so a long sidebar of tables is
 * readable at a glance instead of "1163872". Returns "0" for null/undefined.
 */
export function formatCount(n: number | null | undefined): string {
  if (n === null || n === undefined || Number.isNaN(n)) return '0';
  return Number(n).toLocaleString('en-US');
}

/** "1 row", "2 rows": the formatted count followed by the noun, pluralised with 's'. */
export function countOf(n: number | null | undefined, noun: string): string {
  return `${formatCount(n)} ${n === 1 ? noun : `${noun}s`}`;
}

/**
 * Solid-pill colour classes for a project status <Badge>. Active is our teal
 * (green/turquoise) accent; deactivated is neutral gray. Pass to Badge's
 * className — twMerge lets it override the variant's default background.
 */
export function projectStatusBadgeClass(status: string | null | undefined): string {
  switch (status) {
    case 'ACTIVE':
      return 'bg-teal-700 text-white border-transparent hover:bg-teal-700';
    case 'PAUSED':
      return 'bg-amber-700 text-white border-transparent hover:bg-amber-700';
    case 'DEACTIVATED':
      return 'bg-slate-600 text-white border-transparent hover:bg-slate-600';
    case 'DELETED':
      return 'bg-red-700 text-white border-transparent hover:bg-red-700';
    default:
      return '';
  }
}

/**
 * The one word the product uses for each project status, everywhere a status
 * is shown: Active, Deactivated, Deleted. The enum value `PAUSED` is an
 * internal identifier for the deactivated state; customers never read it.
 * Legacy `DEACTIVATED` rows read the same word — they are the same thing.
 */
export function projectStatusLabel(status: string | null | undefined): string {
  switch (status) {
    case 'ACTIVE':
      return 'Active';
    case 'PAUSED':
      return 'Deactivated';
    case 'DEACTIVATED':
      return 'Deactivated';
    case 'DELETED':
      return 'Deleted';
    // Async create (#331).
    case 'PROVISIONING':
      return 'Provisioning';
    case 'FAILED':
      return 'Setup failed';
    default:
      return status ? status.charAt(0) + status.slice(1).toLowerCase() : '';
  }
}

/** Case- and accent-insensitive form for search: Turkish dotted and dotless i fold to a plain i, accented letters lose their marks. */
export function foldText(s: string): string {
  return s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\u0131/g, 'i');
}
