'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { X, Sparkles } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useImportProgress } from '@/lib/import-progress-context';
import type { ChangelogKind } from '@/lib/changelog';
import { entryLanguage } from '@/lib/changelog-language';
import { fetchLatestChangelog } from '@/lib/latest-changelog';

const DISMISSED_KEY = 'basefyio_changelog_popup_dismissed';
const SEEN_KEY = 'basefyio_changelog_last_seen';

interface LatestEntry {
  slug: string;
  date: string;
  title: string;
  version?: string;
  kind: ChangelogKind;
  summary: string;
  lang?: string;
}

const KIND_COLORS: Record<ChangelogKind, string> = {
  feature: 'bg-success-subtle text-success-text',
  bugfix: 'bg-warning-subtle text-warning-text',
  improvement: 'bg-info-subtle text-info-text',
  breaking: 'bg-danger-subtle text-danger-text',
};

export function ChangelogPopup() {
  const t = useTranslations('shell.changelog');
  const locale = useLocale();
  const [entry, setEntry] = useState<LatestEntry | null>(null);
  const [visible, setVisible] = useState(false);
  const { activeImport } = useImportProgress();

  useEffect(() => {
    let cancelled = false;

    fetchLatestChangelog()
      .then((data) => {
        if (cancelled || !data?.latest) return;
        const latest = data.latest as LatestEntry;
        if (!latest.slug || !latest.date) return;

        try {
          const dismissed = localStorage.getItem(DISMISSED_KEY);
          if (dismissed && dismissed >= latest.date) return;
        } catch {}

        setEntry(latest);
        setVisible(true);
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
    // Asked again when the language changes: the entry's words come from the server in one language.
  }, [locale]);

  function handleDismiss(e: React.MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    if (entry) {
      try {
        localStorage.setItem(DISMISSED_KEY, entry.date);
      } catch {}
    }
    setVisible(false);
  }

  function handleClick() {
    if (entry) {
      try {
        localStorage.setItem(SEEN_KEY, entry.date);
        localStorage.setItem(DISMISSED_KEY, entry.date);
      } catch {}
    }
  }

  if (!visible || !entry || activeImport) return null;

  return (
    <div className="fixed bottom-[4.75rem] left-3 right-3 z-20 sm:left-auto sm:right-4 md:bottom-4 md:right-[calc(var(--ai-dock-w,0px)+var(--guide-dock-w,0px)+1rem)] md:z-40 animate-in slide-in-from-bottom-4 fade-in duration-300">
      <Link
        href={`/dashboard/changelog/${entry.slug}`}
        onClick={handleClick}
        className="group block w-full sm:w-80 rounded-md border bg-background/95 transition-colors hover:border-primary/40"
      >
        <div className="p-3 sm:p-4">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
              <Sparkles className="h-4 w-4 text-warning-text shrink-0" />
              {t('heading')}
            </div>
            <button
              onClick={handleDismiss}
              className="shrink-0 rounded-md p-0.5 text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
              aria-label={t('dismiss')}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="mt-2.5">
            <div className="flex items-center gap-2 flex-wrap">
              <span className={`inline-flex items-center rounded-xs px-2 py-0.5 text-xs font-semibold ${KIND_COLORS[entry.kind]}`}>
                {t(`kind.${entry.kind}`)}
              </span>
              {entry.version && (
                <span className="text-xs font-mono text-muted-foreground">
                  {entry.version}
                </span>
              )}
            </div>
            <p className="mt-1.5 text-sm font-medium text-foreground leading-snug line-clamp-2" {...entryLanguage(entry, locale)}>
              {entry.title}
            </p>
            {entry.summary && (
              <p className="mt-1 hidden text-xs text-muted-foreground leading-relaxed line-clamp-2 sm:block" {...entryLanguage(entry, locale)}>
                {entry.summary}
              </p>
            )}
          </div>

          <div className="mt-2 text-xs font-medium text-link group-hover:underline sm:mt-3">
            {t('readMore')}
          </div>
        </div>
      </Link>
    </div>
  );
}
