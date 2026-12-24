'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { PowerOff } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { api } from '@/lib/api';
import { errorText } from '@/lib/i18n/error-text';
import type { Project } from '@/lib/types';
import { Button } from '@/components/ui/button';

/** Shown on every page of a deactivated project, so no page reads as if it were live (#314). */
export function ProjectPausedNotice({
  project,
  onActivated,
}: {
  project: Project;
  onActivated: () => void | Promise<void>;
}) {
  const t = useTranslations('projectShell');
  const tState = useTranslations('common.projectState');
  const tErrors = useTranslations('errors');
  const [busy, setBusy] = useState(false);
  if (project.status !== 'PAUSED') return null;

  async function activate() {
    setBusy(true);
    try {
      const res = await api.projects.reactivate(project.id);
      await onActivated();
      toast.success(res?.authRecreated ? tState('authRecreated') : t('wake.done'));
    } catch (err) {
      toast.error(errorText(err, tErrors, { fallback: t('wake.failed') }));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-3 border-b border-warning/40 bg-warning/10 px-4 py-2 text-sm"
    >
      <PowerOff className="h-4 w-4 shrink-0 text-warning-text" aria-hidden />
      <p className="min-w-0 flex-1">
        {t.rich('paused.notice', { strong: (words) => <span className="font-semibold">{words}</span> })}
      </p>
      <Button type="button" size="sm" variant="outline" onClick={activate} disabled={busy}>
        {t(busy ? 'paused.activating' : 'paused.activate')}
      </Button>
    </div>
  );
}
