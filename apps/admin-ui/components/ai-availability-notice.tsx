'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Lock } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { api } from '@/lib/api';
import type { Translator } from '@/lib/i18n/translator';
import { AI_PLAN_REQUIRED, type AiAvailability } from '@/lib/ai-availability';

/**
 * Asks GET /ai/availability for the open project (or the active team) while
 * the panel is open (#301, #352). Null until it answers, and when it cannot be
 * asked: the panel then stays usable and a refusal shows on send.
 */
export function useAiAvailability(projectId: string | undefined, open: boolean) {
  const [availability, setAvailability] = useState<AiAvailability | null>(null);
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    api.ai
      .availability(projectId)
      .then((a) => {
        if (!cancelled) setAvailability(a ?? null);
      })
      .catch(() => {
        if (!cancelled) setAvailability(null);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, open]);
  return [availability, setAvailability] as const;
}

/** Why, in the reader's language; a reason only a newer API knows is shown as it writes it. */
function unavailableText({ code, message }: AiAvailability, t: Translator<'assistant.unavailable'>): string {
  const known = (['AI_PLAN_REQUIRED', 'AI_NOT_CONFIGURED', 'AI_KEY_UNREADABLE'] as const).find((c) => c === code);
  return known ? t(`reason.${known}`) : message || t('message');
}

/** Shown above the composer when the assistant does not answer here. */
export function AiUnavailableNotice({ availability }: { availability: AiAvailability }) {
  const t = useTranslations('assistant.unavailable');
  const plan = availability.code === AI_PLAN_REQUIRED;
  return (
    <div role="status" className="flex items-start gap-2 rounded-lg border border-warning-border bg-warning-subtle px-3 py-2 text-xs text-warning-text">
      <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      <div className="space-y-1">
        <p>{unavailableText(availability, t)}</p>
        {plan && (
          <p>
            {t.rich('upgradeOrOwnKey', {
              link: (words) => (
                <Link href="/dashboard/billing" className="font-medium underline">
                  {words}
                </Link>
              ),
            })}
          </p>
        )}
      </div>
    </div>
  );
}

/**
 * What the panel shows instead of an empty conversation when the plan has no assistant: one compact card at the
 * top of the panel, not a blank full-height view.
 */
export function AiUpgradeCard({ availability }: { availability: AiAvailability }) {
  const t = useTranslations('assistant.unavailable');
  const plan = availability.code === AI_PLAN_REQUIRED;
  return (
    <div role="status" className="rounded-lg border bg-muted/40 p-3 text-xs">
      <div className="flex items-center gap-2">
        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border bg-background">
          <Lock className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />
        </span>
        <p className="text-sm font-semibold">{t(plan ? 'proFeature' : 'title')}</p>
      </div>
      <p className="mt-2 text-muted-foreground">
        {unavailableText(availability, t)}
      </p>
      {plan && (
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
          <Link
            href="/dashboard/billing"
            className="inline-flex h-8 items-center rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground hover:opacity-90"
          >
            {t('upgrade')}
          </Link>
          <span className="text-muted-foreground">{t('orOwnKey')}</span>
        </div>
      )}
    </div>
  );
}
