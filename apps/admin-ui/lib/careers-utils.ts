// Pure helpers for the careers console page (labels, tones, retention, slugs, query strings, sizes).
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

const APPLICATION_LABEL: Record<JobApplicationStatus, string> = {
  NEW: 'New',
  REVIEWING: 'Reviewing',
  INTERVIEW: 'Interview',
  OFFER: 'Offer',
  HIRED: 'Hired',
  REJECTED: 'Rejected',
  WITHDRAWN: 'Withdrawn',
};

const APPLICATION_TONE: Record<JobApplicationStatus, CareersTone> = {
  NEW: 'brand',
  REVIEWING: 'info',
  INTERVIEW: 'warning',
  OFFER: 'warning',
  HIRED: 'success',
  REJECTED: 'danger',
  WITHDRAWN: 'neutral',
};

export function applicationStatusLabel(s: JobApplicationStatus): string {
  return APPLICATION_LABEL[s] ?? s;
}

export function applicationStatusTone(s: JobApplicationStatus): CareersTone {
  return APPLICATION_TONE[s] ?? 'neutral';
}

const POSTING_LABEL: Record<JobPostingStatus, string> = { DRAFT: 'Draft', PUBLISHED: 'Published', CLOSED: 'Closed' };
const POSTING_TONE: Record<JobPostingStatus, CareersTone> = { DRAFT: 'neutral', PUBLISHED: 'success', CLOSED: 'danger' };

export function postingStatusLabel(s: JobPostingStatus): string {
  return POSTING_LABEL[s] ?? s;
}

export function postingStatusTone(s: JobPostingStatus): CareersTone {
  return POSTING_TONE[s] ?? 'neutral';
}

export const EMPLOYMENT_TYPES: Array<{ value: JobEmploymentType; label: string }> = [
  { value: 'FULL_TIME', label: 'Full-time' },
  { value: 'PART_TIME', label: 'Part-time' },
  { value: 'CONTRACT', label: 'Contract' },
  { value: 'INTERNSHIP', label: 'Internship' },
];

export const WORK_MODES: Array<{ value: JobWorkMode; label: string }> = [
  { value: 'REMOTE', label: 'Remote' },
  { value: 'HYBRID', label: 'Hybrid' },
  { value: 'ONSITE', label: 'On-site' },
];

export function employmentTypeLabel(v: JobEmploymentType): string {
  return EMPLOYMENT_TYPES.find((e) => e.value === v)?.label ?? v;
}

export function workModeLabel(v: JobWorkMode | null): string {
  return v ? (WORK_MODES.find((e) => e.value === v)?.label ?? v) : '';
}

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

/** "Due", "Due in 1 day", "Due in 45 days". */
export function retentionLabel(retainUntil: string, now: number = Date.now()): string {
  if (isRetentionDue(retainUntil, now)) return 'Due now';
  const d = retentionDaysLeft(retainUntil, now);
  return d === 1 ? 'In 1 day' : `In ${d} days`;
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
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Field names a failed publish names: the API answers `details: { missing: string[] }`. */
export function missingFieldsFromDetails(details: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  const missing = (details as { missing?: unknown } | null | undefined)?.missing;
  if (Array.isArray(missing)) {
    missing.forEach((name) => {
      if (typeof name === 'string' && name) {
        out[name] = name === 'location' ? 'Add a location, or set the work mode to Remote' : 'Required to publish';
      }
    });
  }
  return out;
}

/** Hint line for a draft: "Add a location before publishing." */
export function publishHint(missing: string[] | undefined): string {
  if (!missing || missing.length === 0) return '';
  const label = (f: string) => (f === 'about' ? 'an about text' : f === 'location' ? 'a location' : f === 'workMode' ? 'a work mode' : `the ${f}`);
  const names = missing.map(label);
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0];
  return `Add ${list} before publishing.`;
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
}): Record<string, string> {
  const out: Record<string, string> = {};
  const need = (k: keyof typeof p, v: string | null) => {
    if (!v || !v.trim()) out[k] = 'Required to publish';
  };
  need('title', p.title);
  need('summary', p.summary);
  need('team', p.team);
  if (!(p.location && p.location.trim()) && p.workMode !== 'REMOTE') {
    out.location = 'Add a location, or set the work mode to Remote';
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
 * apply: is any posting published, and is "Accepting applications" on.
 */
export function applicationsEmptyHint(summary: Pick<CareersSummary, 'accepting' | 'publishedPostings'>): string {
  const published = summary.publishedPostings > 0;
  if (!published && summary.accepting) {
    return 'No posting is published, so there is nothing to apply to. Publish a posting in the Postings tab.';
  }
  if (!published) {
    return 'No posting is published and applications are switched off. Publish a posting, then turn on "Accepting applications" above.';
  }
  if (!summary.accepting) {
    return 'Applications are switched off, so visitors cannot apply yet. Turn on "Accepting applications" above.';
  }
  return 'New applications appear here as soon as someone applies, and in the notification bell.';
}
