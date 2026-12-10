'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { PowerOff } from 'lucide-react';
import { api } from '@/lib/api';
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
  const [busy, setBusy] = useState(false);
  if (project.status !== 'PAUSED') return null;

  async function activate() {
    setBusy(true);
    try {
      const res = await api.projects.reactivate(project.id);
      await onActivated();
      toast.success(res?.message || 'Project is active again');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to activate the project');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-3 border-b border-amber-500/40 bg-amber-500/10 px-4 py-2 text-sm"
    >
      <PowerOff className="h-4 w-4 shrink-0 text-amber-700 dark:text-amber-400" aria-hidden />
      <p className="min-w-0 flex-1">
        <span className="font-semibold">This project is deactivated.</span> Its API, sign-in, storage and realtime
        do not answer. Team members can still open it here and run SQL from the dashboard.
      </p>
      <Button type="button" size="sm" variant="outline" onClick={activate} disabled={busy}>
        {busy ? 'Activating…' : 'Activate'}
      </Button>
    </div>
  );
}
