'use client';

import { BookOpen, ExternalLink, Lightbulb, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { HelpContent } from '@/lib/context-help-data';
import { messageList } from '@/lib/i18n/message-list';

const DOCS_BASE = process.env.NEXT_PUBLIC_DOCS_URL || 'https://basefyio.com';

/** What the open help panel shows. Loaded when the panel is opened (context-help-panel.tsx). */
export function ContextHelpContent({ page, onClose }: { page: HelpContent; onClose: () => void }) {
  const t = useTranslations('contextHelp');
  const steps = messageList(t, `pages.${page.key}.steps`);
  const tips = messageList(t, `pages.${page.key}.tips`);
  return (
    <aside className="hidden lg:flex w-72 shrink-0 border-l bg-card flex-col">
      {/* Header */}
      <div className="flex items-center justify-between border-b px-4 py-3 shrink-0">
        <div className="flex items-center gap-2">
          <BookOpen className="h-4 w-4 text-primary" />
          <span className="text-sm font-semibold">{t(`pages.${page.key}.title`)}</span>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label={t('close')}
          className="flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground transition-colors"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {/* Description */}
        <p className="text-sm text-muted-foreground leading-relaxed">
          {t(`pages.${page.key}.description`)}
        </p>

        {/* Quick Start Steps */}
        <div>
          <h4 className="text-xs font-semibold text-muted-foreground mb-2">
            {t('quickStart')}
          </h4>
          <ol className="space-y-2">
            {steps.map(({ key, text }, i) => (
              <li key={key} className="flex gap-2 text-sm">
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-muted text-primary text-xs font-semibold">
                  {i + 1}
                </span>
                <span className="text-foreground leading-relaxed">{text}</span>
              </li>
            ))}
          </ol>
        </div>

        {/* Tips */}
        {tips.length > 0 && (
          <div>
            <h4 className="text-xs font-semibold text-muted-foreground mb-2">
              {t('tips')}
            </h4>
            <ul className="space-y-2">
              {tips.map(({ key, text }) => (
                <li key={key} className="flex gap-2 text-sm">
                  <Lightbulb className="h-4 w-4 shrink-0 text-warning-text mt-0.5" />
                  <span className="text-muted-foreground leading-relaxed">{text}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

      {/* Footer — docs link */}
      <div className="border-t px-4 py-3 shrink-0">
        <a
          href={`${DOCS_BASE}${page.docPath}`}
          target="_blank"
          rel="noopener noreferrer"
          className="flex items-center gap-2 rounded-md bg-selected px-3 py-2 text-sm font-medium text-link hover:bg-hover transition-colors"
        >
          <BookOpen className="h-4 w-4" />
          {t('fullDocs')}
          <ExternalLink className="ml-auto h-3 w-3 opacity-60" />
        </a>
      </div>
    </aside>
  );
}
