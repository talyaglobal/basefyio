'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Lock } from 'lucide-react';
import { api } from '@/lib/api';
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

/** Shown above the composer when the assistant does not answer here. */
export function AiUnavailableNotice({ availability }: { availability: AiAvailability }) {
  const plan = availability.code === AI_PLAN_REQUIRED;
  return (
    <div role="status" className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
      <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      <div className="space-y-1">
        <p>{availability.message || 'The AI assistant is not available here.'}</p>
        {plan && (
          <p>
            <Link href="/dashboard/billing" className="font-medium underline">
              Upgrade the plan
            </Link>{' '}
            or add your own AI provider key in the project&apos;s AI settings.
          </p>
        )}
      </div>
    </div>
  );
}
