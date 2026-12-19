/** Pure display helpers for the Feedbacks page. */

const STATUS_LABELS: Record<string, string> = {
  OPEN: 'Open',
  IN_PROGRESS: 'In progress',
  DONE: 'Done',
  CLOSED: 'Closed',
};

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

/** STATUS_CHANGED -> "Status changed". */
export function activityActionLabel(action: string): string {
  const text = action.replaceAll('_', ' ').toLowerCase();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** "OPEN → IN_PROGRESS" -> "Open → In progress"; other detail text is left alone. */
export function activityDetailLabel(detail: string): string {
  return detail.replace(/\b(OPEN|IN_PROGRESS|DONE|CLOSED)\b/g, (s) => STATUS_LABELS[s] ?? s);
}

/**
 * Tooltip of the sidebar badge on "Your Feedbacks". The badge counts items whose status or
 * comment count changed since the page was last opened, not the Open items.
 */
export function feedbackBadgeTitle(updates: number): string {
  const items = updates === 1 ? '1 of your feedbacks has' : `${updates} of your feedbacks have`;
  return `${items} a new status or reply since you last looked. This is not the number of Open feedbacks.`;
}

/** Says which items the Issues and Ideas counts include: they follow the selected status (and search). */
export function typeCountsNote(status: string | null): string {
  if (!status) return 'Issues and Ideas count feedbacks of every status.';
  return `Issues and Ideas count only feedbacks with the status ${STATUS_LABELS[status] ?? status}.`;
}
