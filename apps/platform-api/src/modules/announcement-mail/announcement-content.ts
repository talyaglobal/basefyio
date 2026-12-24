import { baseLayout } from '../email/templates/base.template';
import { escapeHtml } from '../email/html-to-text';
import { englishAttributes } from '../email/i18n/mail-locale';
import { mailText } from '../email/i18n/mail-text';

/** One changelog entry as `GET /api/changelog` on the dashboard returns it. */
export interface ChangelogListEntry {
  slug: string;
  date: string; // YYYY-MM-DD
  title: string;
  kind: string;
  version?: string;
  summary?: string;
}

/** Only these kinds are product news; bug fixes and breaking/internal notes never go out. */
export const ANNOUNCED_KINDS = new Set(['feature', 'improvement']);

/** The most entries one digest lists; the rest are behind the changelog link. */
export const MAX_ENTRIES_PER_DIGEST = 6;

/** Test and placeholder accounts that never get product news. */
const BUILT_IN_EXCLUDED_DOMAINS = ['@asd.com', '@fxc.oij', '@basefyio.local'];

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function parseExcludeList(raw: string | undefined): string[] {
  return String(raw ?? '')
    .split(/[,\s]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

/**
 * True for an address that must never get product news: not a deliverable
 * address, a built-in test domain, an `e2e…` test account, or an entry of
 * ANNOUNCEMENT_MAIL_EXCLUDE (a full address, or `@domain` / `domain` suffix).
 */
export function isExcludedEmail(email: string, extra: string[] = []): boolean {
  const e = String(email ?? '').trim().toLowerCase();
  if (!EMAIL_RE.test(e)) return true;
  if (e.startsWith('e2e')) return true;
  if (BUILT_IN_EXCLUDED_DOMAINS.some((d) => e.endsWith(d))) return true;
  for (const x of extra) {
    if (x.includes('@') && !x.startsWith('@')) {
      if (e === x) return true;
    } else {
      const domain = x.startsWith('@') ? x : `@${x}`;
      if (e.endsWith(domain)) return true;
    }
  }
  return false;
}

function versionParts(v?: string): number[] {
  return (v || '0').replace(/^v/, '').split('.').map((n) => Number(n) || 0);
}

/** Newest first: date, then version (the dashboard's changelog order). */
export function compareEntriesNewestFirst(a: ChangelogListEntry, b: ChangelogListEntry): number {
  if (a.date !== b.date) return a.date < b.date ? 1 : -1;
  const va = versionParts(a.version);
  const vb = versionParts(b.version);
  for (let i = 0; i < 3; i++) if ((va[i] ?? 0) !== (vb[i] ?? 0)) return (vb[i] ?? 0) - (va[i] ?? 0);
  return a.slug < b.slug ? 1 : a.slug > b.slug ? -1 : 0;
}

/**
 * The entries worth announcing this run: kind feature or improvement, a title,
 * dated within the lookback window (and not in the future). Newest first.
 */
export function announceableEntries(entries: ChangelogListEntry[], now: Date, lookbackDays: number): ChangelogListEntry[] {
  const since = new Date(now.getTime() - lookbackDays * 86_400_000).toISOString().slice(0, 10);
  const today = now.toISOString().slice(0, 10);
  return (Array.isArray(entries) ? entries : [])
    .filter(
      (e) =>
        e &&
        typeof e.slug === 'string' &&
        typeof e.title === 'string' &&
        typeof e.date === 'string' &&
        ANNOUNCED_KINDS.has(String(e.kind)) &&
        e.date >= since &&
        e.date <= today,
    )
    .sort(compareEntriesNewestFirst);
}

/**
 * What one user gets: the announceable entries they have not been mailed yet
 * and that are not older than their account (a new customer is not told about
 * what already existed when they signed up).
 */
export function entriesForUser(
  entries: ChangelogListEntry[],
  alreadySent: Set<string>,
  userCreatedAt: Date,
): ChangelogListEntry[] {
  const joined = userCreatedAt.toISOString().slice(0, 10);
  return entries.filter((e) => !alreadySent.has(e.slug) && e.date >= joined);
}

export function digestSubject(entries: ChangelogListEntry[], locale = 'en'): string {
  const features = entries.filter((e) => e.kind === 'feature');
  const lead = features[0] ?? entries[0];
  return mailText(locale, 'news.digest').text('subject', { title: lead.title, more: entries.length - 1 });
}

const BUTTON =
  "display: inline-block; background-color: #2563eb; color: #ffffff; text-decoration: none; " +
  "padding: 14px 36px; border-radius: 10px; font-family: -apple-system, BlinkMacSystemFont, " +
  "'Segoe UI', Roboto, sans-serif; font-size: 15px; font-weight: 600; letter-spacing: 0.2px;";

/**
 * The digest mail. Features first, then improvements; at most MAX_ENTRIES_PER_DIGEST listed.
 * The entries come from the changelog, which is English; everything around them is in `locale`.
 */
export function renderDigest(data: {
  entries: ChangelogListEntry[];
  firstName?: string | null;
  appUrl: string;
  unsubscribeUrl: string;
}, locale = 'en'): { subject: string; html: string } {
  const t = mailText(locale, 'news.digest');
  const english = englishAttributes(locale);
  const app = data.appUrl.replace(/\/+$/, '');
  const ordered = [
    ...data.entries.filter((e) => e.kind === 'feature'),
    ...data.entries.filter((e) => e.kind !== 'feature'),
  ];
  const shown = ordered.slice(0, MAX_ENTRIES_PER_DIGEST);
  const more = ordered.length - shown.length;
  const items = shown
    .map((e) => {
      const url = `${app}/changelog/${encodeURIComponent(e.slug)}`;
      const tag = t(e.kind === 'feature' ? 'feature' : 'improvement');
      const version = e.version ? ` <span style="color: #94a3b8; font-size: 12px;">${escapeHtml(e.version)}</span>` : '';
      return `
        <div class="info-card" style="background-color: #f1f5f9; border-radius: 12px; padding: 16px 20px; margin: 16px 0; border-left: 4px solid #2563eb;">
          <div class="info-card-title" style="font-size: 12px; font-weight: 600; color: #64748b; text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 6px;">${tag}${version}</div>
          <div class="info-card-value" style="font-size: 15px; font-weight: 600; color: #0f172a; margin-bottom: 6px;"><a href="${escapeHtml(url)}" target="_blank"${english} style="color: #0f172a; text-decoration: none;">${escapeHtml(e.title)}</a></div>
          ${e.summary ? `<div${english} style="font-size: 14px; color: #475569; line-height: 1.6;">${escapeHtml(e.summary)}</div>` : ''}
        </div>`;
    })
    .join('');
  const content = `
      <div class="body">
        <h1 class="greeting">${t('title')}</h1>
        <p class="text">${data.firstName ? t('introNamed', { name: data.firstName }) : t('intro')}</p>
        ${items}
        ${more > 0 ? `<p class="text" style="font-size: 14px;">${t('more', { count: more })}</p>` : ''}
        <div style="text-align: center; margin: 28px 0;">
          <a href="${escapeHtml(`${app}/changelog`)}" target="_blank" style="${BUTTON}">${t('open')}</a>
        </div>
        <div class="divider"></div>
        <p class="text" style="font-size: 13px; color: #94a3b8;">
          ${t('reason')}
        </p>
      </div>`;
  const footer = `
        <p class="footer-text" style="margin-top: 8px;">
          <a href="${escapeHtml(data.unsubscribeUrl)}" class="footer-link" style="color: #64748b; text-decoration: underline;">${t('unsubscribe')}</a>
          &middot; <a href="${escapeHtml(`${app}/dashboard/account`)}" class="footer-link" style="color: #64748b;">${t('preferences')}</a>
        </p>`;
  return { subject: digestSubject(ordered, locale), html: baseLayout(content, footer, locale) };
}

/** RFC 2369 / RFC 8058 headers: mail clients show their own one-click "Unsubscribe". */
export function unsubscribeHeaders(oneClickUrl: string): Record<string, string> {
  return {
    'List-Unsubscribe': `<${oneClickUrl}>`,
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
  };
}
