// Pure helpers for the careers console page (labels, tones, retention, slugs, query strings, sizes).
import { formatFixed } from '@/lib/billing-format';
import type {
  CareersSummary,
  JobApplicationCounts,
  JobApplicationQuery,
  JobApplicationStatus,
  JobEmploymentType,
  JobPostingStatus,
  JobWorkMode,
} from './careers-types';

export type CareersTone = 'success' | 'warning' | 'danger' | 'info' | 'neutral' | 'brand';

export const APPLICATION_STATUSES: JobApplicationStatus[] = [
  'NEW',
  'REVIEWING',
  'INTERVIEW',
  'OFFER',
  'HIRED',
  'REJECTED',
  'WITHDRAWN',
];

const APPLICATION_TONE: Record<JobApplicationStatus, CareersTone> = {
  NEW: 'brand',
  REVIEWING: 'info',
  INTERVIEW: 'warning',
  OFFER: 'warning',
  HIRED: 'success',
  REJECTED: 'danger',
  WITHDRAWN: 'neutral',
};

export function applicationStatusTone(s: JobApplicationStatus): CareersTone {
  return APPLICATION_TONE[s] ?? 'neutral';
}

export const POSTING_STATUSES: JobPostingStatus[] = ['DRAFT', 'PUBLISHED', 'CLOSED'];

const POSTING_TONE: Record<JobPostingStatus, CareersTone> = { DRAFT: 'neutral', PUBLISHED: 'success', CLOSED: 'danger' };

export function postingStatusTone(s: JobPostingStatus): CareersTone {
  return POSTING_TONE[s] ?? 'neutral';
}

// The words for these values are in messages/en/consoleCareers.json (components/console/careers/shared.tsx).
export const EMPLOYMENT_TYPES: JobEmploymentType[] = ['FULL_TIME', 'PART_TIME', 'CONTRACT', 'INTERNSHIP'];

export const WORK_MODES: JobWorkMode[] = ['REMOTE', 'HYBRID', 'ONSITE'];

const DAY_MS = 24 * 60 * 60 * 1000;

/** Whole days until the retention date; negative once it has passed. */
export function retentionDaysLeft(retainUntil: string, now: number = Date.now()): number {
  const t = new Date(retainUntil).getTime();
  if (Number.isNaN(t)) return 0;
  return Math.ceil((t - now) / DAY_MS);
}

export function isRetentionDue(retainUntil: string, now: number = Date.now()): boolean {
  const t = new Date(retainUntil).getTime();
  return !Number.isNaN(t) && t <= now;
}

/** Days left until the retention date, or `null` once it is due. */
export function retentionDaysUntilDue(retainUntil: string, now: number = Date.now()): number | null {
  return isRetentionDue(retainUntil, now) ? null : retentionDaysLeft(retainUntil, now);
}

/** URL slug from a title: lower-case ASCII, hyphen separated, at most 120 characters (the column limit). */
export function slugFromTitle(title: string): string {
  return title
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 120)
    .replace(/-+$/g, '');
}

export function isValidSlug(slug: string): boolean {
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) && slug.length <= 120;
}

/** Query string for the applications list; empty values are left out. */
export function buildApplicationsQuery(q: JobApplicationQuery): string {
  const p = new URLSearchParams();
  if (q.status) p.set('status', q.status);
  if (q.postingId) p.set('postingId', q.postingId);
  const text = q.q?.trim();
  if (text) p.set('q', text);
  if (q.cursor) p.set('cursor', q.cursor);
  if (q.limit) p.set('limit', String(q.limit));
  const s = p.toString();
  return s ? `?${s}` : '';
}

/** Total across statuses, from the API's counts (its own `total` wins when present). */
export function totalCount(counts: Partial<JobApplicationCounts>): number {
  if (typeof counts.total === 'number') return counts.total;
  return APPLICATION_STATUSES.reduce((sum, s) => sum + (counts[s] ?? 0), 0);
}

export function formatFileSize(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${formatFixed(bytes / 1024, bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${formatFixed(bytes / (1024 * 1024), 1)} MB`;
}

/** What is wrong with a field that publishing needs; a key of `fieldError` in the consoleCareers catalog. */
export type PublishProblem = 'required' | 'location';

/** Field names a failed publish names: the API answers `details: { missing: string[] }`. */
export function missingFieldsFromDetails(details: unknown): Record<string, PublishProblem> {
  const out: Record<string, PublishProblem> = {};
  const missing = (details as { missing?: unknown } | null | undefined)?.missing;
  if (Array.isArray(missing)) {
    missing.forEach((name) => {
      if (typeof name === 'string' && name) {
        out[name] = name === 'location' ? 'location' : 'required';
      }
    });
  }
  return out;
}

/**
 * "a, b and c" in the reader's language. English uses the British list style, which has no comma
 * before "and", as this page has always written it.
 */
export function joinList(items: string[], locale: string): string {
  return new Intl.ListFormat(locale === 'en' ? 'en-GB' : locale, { type: 'conjunction' }).format(items);
}

/** Publish needs these; mirrors the API rule so the editor can warn before the request. */
export function missingForPublish(p: {
  title: string;
  summary: string;
  team: string;
  location: string | null;
  workMode: JobWorkMode | null;
  about: string;
  responsibilities: string;
  requirements: string;
}): Record<string, PublishProblem> {
  const out: Record<string, PublishProblem> = {};
  const need = (k: keyof typeof p, v: string | null) => {
    if (!v || !v.trim()) out[k] = 'required';
  };
  need('title', p.title);
  need('summary', p.summary);
  need('team', p.team);
  if (!(p.location && p.location.trim()) && p.workMode !== 'REMOTE') {
    out.location = 'location';
  }
  need('about', p.about);
  need('responsibilities', p.responsibilities);
  need('requirements', p.requirements);
  return out;
}

/** `YYYY-MM-DD` for a date input from an ISO timestamp (UTC date); empty when missing or invalid. */
export function isoToDateInput(iso: string | null | undefined): string {
  if (!iso) return '';
  const t = new Date(iso);
  return Number.isNaN(t.getTime()) ? '' : t.toISOString().slice(0, 10);
}

/** End of the chosen day (UTC) as an ISO timestamp; null for an empty or invalid value. */
export function dateInputToIso(value: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const t = new Date(`${value}T23:59:59.000Z`);
  return Number.isNaN(t.getTime()) ? null : t.toISOString();
}

/** Only http(s) links are opened from an applicant's answers; anything else stays plain text. */
export function safeHttpUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const u = new URL(value);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : null;
  } catch {
    return null;
  }
}

/**
 * What the empty Applications list should say, from the two facts that decide whether anyone can
 * apply: is any posting published, and is "Accepting applications" on. A key of `emptyHint` in the
 * consoleCareers catalog.
 */
export function applicationsEmptyHint(
  summary: Pick<CareersSummary, 'accepting' | 'publishedPostings'>,
): 'nothingPublished' | 'nothingPublishedAndOff' | 'off' | 'waiting' {
  const published = summary.publishedPostings > 0;
  if (!published && summary.accepting) return 'nothingPublished';
  if (!published) return 'nothingPublishedAndOff';
  if (!summary.accepting) return 'off';
  return 'waiting';
}
