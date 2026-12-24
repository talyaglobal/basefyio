/** Pure display helpers for the Feedbacks page. */
import type { AppMessages } from '@/lib/i18n/messages';
import type { Translator } from '@/lib/i18n/translator';

type ActivityStatus = keyof AppMessages['feedbacks']['activity']['status'];
type ActivityAction = keyof AppMessages['feedbacks']['activity']['action'];

/** Old product domain -> current one, so stored "Page" links keep working. */
export function currentPageUrl(url: string): string {
  try {
    const u = new URL(url);
    let changed = false;
    if (u.hostname === 'kolaybase.com' || u.hostname.endsWith('.kolaybase.com')) {
      u.hostname = u.hostname.replace(/kolaybase\.com$/, 'basefyio.com');
      changed = true;
    }
    // Pages that no longer exist open the dashboard instead of a 404.
    if (u.pathname === '/dashboard/management' || u.pathname.startsWith('/dashboard/management/')) {
      u.pathname = '/dashboard';
      changed = true;
    }
    if (changed) return u.toString();
  } catch {
    /* relative or malformed: leave as stored */
  }
  return url;
}

/** Who sent it: the stored email, else the account's name or email, else nothing. */
export function feedbackAuthor(fb: {
  email?: string | null;
  user?: { email?: string | null; firstName?: string | null; lastName?: string | null } | null;
}): string {
  if (fb.email?.trim()) return fb.email.trim();
  const name = [fb.user?.firstName, fb.user?.lastName].filter(Boolean).join(' ').trim();
  return name || fb.user?.email?.trim() || '';
}

/** STATUS_CHANGED -> "Status changed"; an action without a message of its own is written from its code. */
export function activityActionLabel(action: string, t: Translator<'feedbacks.activity'>): string {
  const key = `action.${action as ActivityAction}` as const;
  if (t.has(key)) return t(key);
  const text = action.replaceAll('_', ' ').toLowerCase();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** "OPEN → IN_PROGRESS" -> "Open → In progress"; other detail text is left alone. */
export function activityDetailLabel(detail: string, t: Translator<'feedbacks.activity'>): string {
  return detail.replace(/\b(OPEN|IN_PROGRESS|AWAITING_REPLY|DONE|CLOSED)\b/g, (s) => t(`status.${s as ActivityStatus}`));
}

/**
 * The sidebar badge on "Your Feedbacks" counts two kinds of the user's own items, each once:
 * `changed` = status or comment count changed since the page was last opened; `awaiting` =
 * status Awaiting reply and the newest comment is not the user's (the answer is theirs to give).
 * An item that is both counts once, so `total` is what the badge shows.
 */
export type FeedbackBadgeCounts = { total: number; changed: number; awaiting: number };

type BadgeRow = {
  id: string;
  userId: string;
  status: string;
  deletedAt?: string | null;
  lastCommentByUserId?: string | null;
};

export function feedbackBadgeCounts(
  rows: BadgeRow[],
  uid: string,
  isChanged: (r: BadgeRow) => boolean,
): FeedbackBadgeCounts {
  let total = 0;
  let changed = 0;
  let awaiting = 0;
  for (const r of rows) {
    if (r.userId !== uid || r.deletedAt) continue;
    const c = isChanged(r);
    const a = r.status === 'AWAITING_REPLY' && r.lastCommentByUserId !== uid;
    if (c) changed++;
    if (a) awaiting++;
    if (c || a) total++;
  }
  return { total, changed, awaiting };
}

/**
 * ROOT badge: items that need the team's attention = OPEN items nobody has answered yet, plus OPEN or
 * IN_PROGRESS items whose newest comment is by the reporter. Awaiting reply items are the reporter's move.
 */
export function rootAttentionCount(rows: BadgeRow[]): number {
  let n = 0;
  for (const r of rows) {
    if (r.deletedAt) continue;
    const reporterLast = !!r.lastCommentByUserId && r.lastCommentByUserId === r.userId;
    if (r.status === 'OPEN' && (!r.lastCommentByUserId || reporterLast)) n++;
    else if (r.status === 'IN_PROGRESS' && reporterLast) n++;
  }
  return n;
}

/**
 * Unread items per status, for the chips on the Feedback page and the sidebar badge.
 * ROOT: an item the team has to answer (see rootAttentionCount) whose status/comment count differs from the
 * one last seen. Reporter: own items that changed since they last looked, or await their reply.
 */
export function unreadByStatus(
  rows: (BadgeRow & { commentCount?: number; comments?: unknown[] })[],
  uid: string,
  isRoot: boolean,
  seen: Record<string, string> | null,
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of rows) {
    if (r.deletedAt) continue;
    const sig = `${r.status}|${r.commentCount ?? r.comments?.length ?? 0}`;
    const wasSeen = seen?.[r.id] === sig;
    let unread: boolean;
    if (isRoot) unread = rootAttentionCount([r]) === 1 && !wasSeen;
    else {
      if (r.userId !== uid) continue;
      const changed = !!seen && seen[r.id] !== undefined && seen[r.id] !== sig;
      unread = changed || (r.status === 'AWAITING_REPLY' && r.lastCommentByUserId !== uid);
    }
    if (unread) out[r.status] = (out[r.status] ?? 0) + 1;
  }
  return out;
}

type CommentRow = { id: string; userId: string; createdAt: string; parentCommentId?: string | null };

/**
 * Comments to mark as new when the Feedback page opens. `seen` is the signature (`status|commentCount`) stored the
 * last time the item was looked at, read BEFORE this visit marked it. Reporter: comments past the seen count that
 * someone else wrote. ROOT: the trailing run of comments the reporter wrote after the team's last one, but only
 * while the item still needs the team and was not seen at this signature.
 */
export function newCommentIds(
  fb: { id: string; userId: string; status: string; deletedAt?: string | null },
  comments: CommentRow[],
  uid: string,
  isRoot: boolean,
  seen: Record<string, string> | null,
): Set<string> {
  const out = new Set<string>();
  const sorted = [...comments].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const sig = `${fb.status}|${sorted.length}`;
  if (fb.deletedAt) return out;
  if (isRoot) {
    const last = sorted[sorted.length - 1];
    const reporterLast = !!last && last.userId === fb.userId;
    const needsTeam = (fb.status === 'OPEN' && (sorted.length === 0 || reporterLast)) || (fb.status === 'IN_PROGRESS' && reporterLast);
    if (!needsTeam || seen?.[fb.id] === sig) return out;
    for (let i = sorted.length - 1; i >= 0 && sorted[i].userId === fb.userId; i--) out.add(sorted[i].id);
    return out;
  }
  if (fb.userId !== uid) return out;
  const was = seen?.[fb.id];
  if (was === undefined) return out;
  const seenCount = Number(was.split('|')[1] ?? sorted.length);
  sorted.slice(seenCount).forEach((c) => { if (c.userId !== uid) out.add(c.id); });
  return out;
}

/**
 * Whether the whole card is new or changed for this viewer (a new feedback, a new status, a new comment).
 * Uses the snapshot taken before the visit marked anything. ROOT: needs the team and not seen at this
 * signature (a brand new OPEN feedback counts). Reporter: changed since last seen, or waiting for their reply.
 */
export function feedbackIsNew(
  fb: { id: string; userId: string; status: string; deletedAt?: string | null },
  comments: CommentRow[],
  uid: string,
  isRoot: boolean,
  seen: Record<string, string> | null,
): boolean {
  if (fb.deletedAt) return false;
  const sorted = [...comments].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const last = sorted[sorted.length - 1];
  const sig = `${fb.status}|${sorted.length}`;
  if (isRoot) {
    const reporterLast = !!last && last.userId === fb.userId;
    const needsTeam = (fb.status === 'OPEN' && (sorted.length === 0 || reporterLast)) || (fb.status === 'IN_PROGRESS' && reporterLast);
    return needsTeam && seen?.[fb.id] !== sig;
  }
  if (fb.userId !== uid) return false;
  const was = seen?.[fb.id];
  const changed = was !== undefined && was !== sig;
  return changed || (fb.status === 'AWAITING_REPLY' && (!last || last.userId !== uid));
}

export function rootBadgeTitle(n: number): string {
  return `${n} feedback${n === 1 ? '' : 's'} need${n === 1 ? 's' : ''} the team's attention and ${n === 1 ? 'is' : 'are'} unread (new, or the reporter replied last).`;
}

/**
 * Which message explains the sidebar badge (`shell.nav.feedbackBadge`): it names both counts, or the one
 * there is. The badge is not the number of Open feedbacks.
 */
export function feedbackBadgeKind(changed: number, awaiting = 0): 'awaiting' | 'changed' | 'both' {
  if (awaiting > 0) return changed > 0 ? 'both' : 'awaiting';
  return 'changed';
}

/** Says which items the Issues and Ideas counts include: they follow the selected status (and search). */
export function typeCountsNote(status: string | null, t: Translator<'feedbacks.typeCounts'>): string {
  return status ? t('one', { status }) : t('every');
}
