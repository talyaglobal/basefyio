'use client';

import { ShieldAlert } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { DB_TLS_DOCS_URL, showDbTlsNotice } from '@/lib/db-tls-notice';

/**
 * The project detail page's TLS notice. Same amber bar as the dashboard's card warning, but
 * not dismissible: it goes away by itself once the platform sees a TLS connection from the
 * project's database user.
 */
export function DbTlsNotice({ project }: { project: { dbTlsNoticeAt?: string | null } | null }) {
  const t = useTranslations('projectShell.dbTlsNotice');
  if (!showDbTlsNotice(project)) return null;
  return (
    <div
      role="alert"
      data-testid="db-tls-notice"
      className="flex shrink-0 items-center justify-between gap-4 border-b border-warning-border bg-warning-subtle px-6 py-3"
    >
      <div className="flex items-start gap-3 text-sm text-warning-text">
        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
        <span>
          <strong>{t('title')}</strong>{' '}
          {t.rich('text', { code: (c) => <code className="font-mono">{c}</code> })}
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-3">
        <a
          href={DB_TLS_DOCS_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="rounded-lg bg-warning px-3 py-1.5 text-xs font-medium text-warning-foreground transition-colors hover:bg-warning/90"
        >
          {t('guide')}
        </a>
      </div>
    </div>
  );
}
