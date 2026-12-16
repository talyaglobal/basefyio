import { type ClassValue, clsx } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

/**
 * tailwind-merge has to know the design system's own utilities (tailwind.config.ts: fontSize, height, width).
 * Without that it reads `text-body-sm` as a text COLOR and silently drops the real color class next to it:
 * every `size="sm"` filled button (Accept, Delete, ...) lost `text-primary-foreground` / `text-danger-foreground`
 * and showed dark text on a dark background. Keep these lists in step with tailwind.config.ts and the
 * @basefyio/ui preset (packages/ui/tokens.json: fontSize, controlHeight; shadow-float).
 */
const FONT_SIZES = [
  'caption', 'body-sm', 'body', 'title-sm', 'title', 'title-lg', 'display', 'mono-xs', 'mono-sm', 'mono',
  'code', 'prose', 'prose-lg', 'lead', 'doc-h1', 'doc-h2', 'doc-h3', 'site-h1', 'site-h2',
  // Material type roles (packages/ui tokens.json, md-*).
  'md-headline-small', 'md-title-large', 'md-title-medium', 'md-title-small', 'md-body-large', 'md-body-medium',
  'md-body-small', 'md-label-large', 'md-label-medium', 'md-label-small',
];
const CONTROL_SIZES = ['control-xs', 'control-sm', 'control', 'control-lg'];

const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      'font-size': [{ text: FONT_SIZES }],
      h: [{ h: CONTROL_SIZES }],
      w: [{ w: CONTROL_SIZES }],
      shadow: [{ shadow: ['float'] }],
    },
  },
});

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
 * Tone classes for a project status <Badge>: the subtle tint, its border and text of
 * the matching tone (success, warning, danger); deactivated is neutral. Pass to Badge's
 * className — twMerge lets it override the variant's default background.
 */
export function projectStatusBadgeClass(status: string | null | undefined): string {
  // One calm look for every state: bordered, plain background, dark text. Only the leading dot carries the tone.
  const base = 'border-border bg-background text-foreground hover:bg-background';
  switch (status) {
    case 'ACTIVE':
      return `${base} [&>svg:first-child]:text-success-text`;
    case 'PAUSED':
    case 'DEACTIVATED':
      // Deactivated is a neutral dot: amber/gold is never a status colour.
      return `${base} [&>svg:first-child]:text-muted-foreground`;
    case 'DELETED':
      return `${base} [&>svg:first-child]:text-danger-text`;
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
