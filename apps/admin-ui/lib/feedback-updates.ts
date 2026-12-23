// Which of the signed-in user's own feedback items need a look: changed since they last looked (a new
// status or comment), or awaiting their reply. The sidebar shows the count so reported items are not forgotten.
import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { getAccessToken, parseJwt } from '@/lib/auth';
import { subscribebasefyioRealtime } from '@/lib/basefyio-realtime';
import { unreadByStatus, type FeedbackBadgeCounts } from '@/lib/feedback-format';

const KEY = 'basefyio_feedback_seen';
const EVENT = 'basefyio:feedback-seen';

type Row = {
  id: string; userId: string; status: string; commentCount?: number; comments?: unknown[];
  deletedAt?: string | null; lastCommentByUserId?: string | null;
};
export type FeedbackUnread = FeedbackBadgeCounts & { byStatus: Record<string, number> };
const NONE: FeedbackUnread = { total: 0, changed: 0, awaiting: 0, byStatus: {} };
type Seen = Record<string, string>;

const signature = (r: Row) => `${r.status}|${r.commentCount ?? r.comments?.length ?? 0}`;

function readSeen(): Seen | null {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as Seen) : null;
  } catch { return null; }
}

/** What the page last marked as seen; read it once per visit, before the visit marks anything. */
export function readSeenSnapshot(): Seen | null {
  return readSeen();
}

function me(): string | null {
  return parseJwt(getAccessToken() ?? '')?.sub ?? null;
}

/** Remember the current state of the user's own items; call it when the feedback page shows them. */
export function markFeedbackSeen(rows: Row[], all = false) {
  const uid = me();
  if (!uid) return;
  const seen = readSeen() ?? {};
  for (const r of rows) if (all || r.userId === uid) seen[r.id] = signature(r);
  try { localStorage.setItem(KEY, JSON.stringify(seen)); } catch {}
  window.dispatchEvent(new Event(EVENT));
}

/** "Mark all read" on the bell: every item the badges count (the same fetch as the count) counts as seen. */
export async function markAllFeedbackSeen(isRoot = false) {
  try {
    const pages = isRoot
      ? await Promise.all(['OPEN', 'IN_PROGRESS', 'AWAITING_REPLY'].map((status) => api.feedback.listPage({ limit: 100, status })))
      : [await api.feedback.listPage({ limit: 100 })];
    markFeedbackSeen(pages.flatMap((p) => p.items), isRoot);
  } catch { /* the badges stay; the next visit to the page clears them */ }
}

export function useFeedbackUpdateCount(isRoot = false): FeedbackUnread {
  const [count, setCount] = useState<FeedbackUnread>(NONE);
  const check = useCallback(async () => {
    const uid = me();
    if (!uid) return;
    try {
      // ROOT sees every item, so only the statuses that can need a reply are fetched; a reporter's own items are few.
      const pages = isRoot
        ? await Promise.all(['OPEN', 'IN_PROGRESS', 'AWAITING_REPLY'].map((status) => api.feedback.listPage({ limit: 100, status })))
        : [await api.feedback.listPage({ limit: 100 })];
      const rows = pages.flatMap((p) => p.items).filter((r) => isRoot || r.userId === uid);
      const seen = readSeen();
      if (!seen && !isRoot) markFeedbackSeen(rows); // first run: nothing is "new"
      const byStatus = unreadByStatus(rows, uid, isRoot, seen);
      const total = Object.values(byStatus).reduce((a, b) => a + b, 0);
      const awaiting = isRoot ? 0 : byStatus.AWAITING_REPLY ?? 0;
      setCount({ total, changed: total - awaiting, awaiting, byStatus });
    } catch { /* keep the last count */ }
  }, [isRoot]);
  useEffect(() => {
    void check();
    const t = setInterval(() => void check(), 120_000);
    const onFocus = () => void check();
    window.addEventListener('focus', onFocus);
    window.addEventListener(EVENT, onFocus);
    const uid = me();
    const unsub = uid
      ? subscribebasefyioRealtime(`user:${uid}`, (e) => {
          if (e.entityType === 'feedback' || e.entityType === 'feedback_comment') void check();
        })
      : null;
    return () => { unsub?.(); clearInterval(t); window.removeEventListener('focus', onFocus); window.removeEventListener(EVENT, onFocus); };
  }, [check]);
  return count;
}
