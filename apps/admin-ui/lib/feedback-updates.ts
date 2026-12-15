// Which of the signed-in user's own feedback items changed since they last looked: a new
// status or a new comment. The sidebar shows the count so reported items are not forgotten.
import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { getAccessToken, parseJwt } from '@/lib/auth';
import { subscribebasefyioRealtime } from '@/lib/basefyio-realtime';

const KEY = 'basefyio_feedback_seen';
const EVENT = 'basefyio:feedback-seen';

type Row = { id: string; userId: string; status: string; commentCount?: number; comments?: unknown[] };
type Seen = Record<string, string>;

const signature = (r: Row) => `${r.status}|${r.commentCount ?? r.comments?.length ?? 0}`;

function readSeen(): Seen | null {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as Seen) : null;
  } catch { return null; }
}

function me(): string | null {
  return parseJwt(getAccessToken() ?? '')?.sub ?? null;
}

/** Remember the current state of the user's own items; call it when the feedback page shows them. */
export function markFeedbackSeen(rows: Row[]) {
  const uid = me();
  if (!uid) return;
  const seen = readSeen() ?? {};
  for (const r of rows) if (r.userId === uid) seen[r.id] = signature(r);
  try { localStorage.setItem(KEY, JSON.stringify(seen)); } catch {}
  window.dispatchEvent(new Event(EVENT));
}

export function useFeedbackUpdateCount(): number {
  const [count, setCount] = useState(0);
  const check = useCallback(async () => {
    const uid = me();
    if (!uid) return;
    try {
      const data = await api.feedback.listPage({ limit: 100 });
      const own = data.items.filter((r) => r.userId === uid);
      const seen = readSeen();
      if (!seen) { markFeedbackSeen(own); setCount(0); return; } // first run: nothing is "new"
      setCount(own.filter((r) => seen[r.id] !== undefined && seen[r.id] !== signature(r)).length);
    } catch { /* keep the last count */ }
  }, []);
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
