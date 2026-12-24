'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Sparkles } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { fetchLatestChangelog } from '@/lib/latest-changelog';

const STORAGE_KEY = 'basefyio_changelog_last_seen';

export function ChangelogWidget() {
  const t = useTranslations('shell.nav');
  const [latestDate, setLatestDate] = useState<string | null>(null);
  const [hasUnseen, setHasUnseen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetchLatestChangelog()
      .then((data) => {
        if (cancelled) return;
        const d = data && data.latest && data.latest.date;
        if (d) setLatestDate(d);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!latestDate) { setHasUnseen(false); return; }
    try {
      const seen = localStorage.getItem(STORAGE_KEY);
      setHasUnseen(!seen || seen < latestDate);
    } catch { setHasUnseen(false); }
  }, [latestDate]);

  function markSeen() {
    if (!latestDate) return;
    try { localStorage.setItem(STORAGE_KEY, latestDate); } catch {}
    setHasUnseen(false);
  }

  const dotClass = 'absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-danger';
  const linkClass = 'relative inline-flex h-9 w-9 items-center justify-center rounded-md text-muted-foreground hover:bg-accent';

  return (
    <Link href="/dashboard/changelog" onClick={markSeen} className={linkClass} title={t('changelog')} aria-label={t('changelog')}>
      <Sparkles className="h-4 w-4" />
      {hasUnseen ? <span aria-hidden className={dotClass} /> : null}
    </Link>
  );
}
