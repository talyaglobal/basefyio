'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Zap } from 'lucide-react';
import { api } from '@/lib/api';
import { EmptyState } from '@/components/ui/empty-state';
import { Button } from '@/components/ui/button';
import type { FunctionsSettings } from '@/lib/functions';

/**
 * Neutral state for a project where Functions is not open: no error. With the project id it says why: suspended by
 * support, not on the plan, or simply switched off (with the way to Project settings, where the switch is).
 */
export function FunctionsUnavailable({ projectId }: { projectId?: string }) {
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
        title="Functions is suspended for this project"
        description={`${settings.suspendedReason ? `Reason: ${settings.suspendedReason}. ` : ''}Your code and settings are kept. Contact support@talyasmart.com to resolve it.`}
      />
    );
  }
  if (settings && !settings.enabled && settings.planIncluded) {
    return (
      <EmptyState icon={Zap} title="Functions is off for this project" description="Turn it on in Project settings to deploy and call functions. Your plan includes it.">
        <Button asChild size="sm">
          <Link href={`/dashboard/projects/${projectId}/settings#functions`}>Open Project settings</Link>
        </Button>
      </EmptyState>
    );
  }
  return (
    <EmptyState
      icon={Zap}
      title="Functions is not available for this project"
      description="It is not turned on for this project or its plan. Nothing is wrong with your project."
    />
  );
}
