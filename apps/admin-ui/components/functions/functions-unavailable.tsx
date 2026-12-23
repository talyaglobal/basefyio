'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Zap } from 'lucide-react';
import { api } from '@/lib/api';
import { EmptyState } from '@/components/ui/empty-state';
import { Button } from '@/components/ui/button';
import type { FunctionsSettings } from '@/lib/functions';

const SUPPORT_EMAIL = 'support@talyasmart.com';

/**
 * Neutral state for a project where Functions is not open: no error. With the project id it says why: suspended by
 * support, not on the plan, or simply switched off (with the way to Project settings, where the switch is).
 */
export function FunctionsUnavailable({ projectId }: { projectId?: string }) {
  const t = useTranslations('functions.unavailable');
  const [settings, setSettings] = useState<FunctionsSettings | null>(null);
  useEffect(() => {
    if (!projectId) return;
    let cancelled = false;
    api.functions
      .settings(projectId)
      .then((s) => !cancelled && setSettings(s))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  if (settings?.suspended) {
    return (
      <EmptyState
        icon={Zap}
        title={t('suspendedTitle')}
        description={
          settings.suspendedReason
            ? t('suspendedDescriptionReason', { reason: settings.suspendedReason, email: SUPPORT_EMAIL })
            : t('suspendedDescription', { email: SUPPORT_EMAIL })
        }
      />
    );
  }
  if (settings && !settings.enabled && settings.planIncluded) {
    return (
      <EmptyState icon={Zap} title={t('offTitle')} description={t('offDescription')}>
        <Button asChild size="sm">
          <Link href={`/dashboard/projects/${projectId}/settings#functions`}>{t('openSettings')}</Link>
        </Button>
      </EmptyState>
    );
  }
  return (
    <EmptyState
      icon={Zap}
      title={t('title')}
      description={t('description')}
    />
  );
}
