'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Loader2 } from 'lucide-react';
import { api } from '@/lib/api';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import type { FunctionsSettings } from '@/lib/functions';

const seconds = (ms: number) => `${Math.round(ms / 1000)} s`;

/**
 * Project settings: the Functions switch (Stage 19). Hidden while Functions is closed on the server (the settings
 * route answers 404). Every plan includes Functions with its limits; at a limit calls stop, nothing is billed.
 */
export function FunctionsSettingsCard({ projectId }: { projectId: string }) {
  const [settings, setSettings] = useState<FunctionsSettings | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api.functions
      .settings(projectId)
      .then((s) => !cancelled && setSettings(s))
      .catch(() => !cancelled && setSettings(null));
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  async function change(enabled: boolean) {
    if (!enabled) {
      const ok = await confirmDialog({
        title: 'Turn Functions off?',
        description: 'Every function of this project stops answering at once, and its schedules stop running. Code, versions and secrets are kept; turning it back on restores them.',
        confirmText: 'Turn off',
      });
      if (!ok) return;
    }
    setSaving(true);
    try {
      setSettings(await api.functions.setEnabled(projectId, enabled));
      toast.success(enabled ? 'Functions turned on' : 'Functions turned off');
    } catch (err: any) {
      toast.error(err?.message || 'Could not change Functions');
    } finally {
      setSaving(false);
    }
  }

  if (!settings) return null;
  const l = settings.limits;
  const blocked = settings.suspended || !settings.planIncluded;

  return (
    <section id="functions" className="space-y-3 rounded-md border bg-card p-6" data-tour="project-settings-functions">
      <div>
        <h2 className="flex items-center gap-2 text-lg font-semibold">
          Functions
          {saving && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
        </h2>
        <p className="text-sm text-muted-foreground">
          Run your own TypeScript at <code>/functions/v1/&lt;name&gt;</code>. Your plan ({settings.planName}) allows {l.functions} functions,{' '}
          {l.invocationsMonth.toLocaleString('en-US')} calls a month, {seconds(l.wallClockMs)} per call and {l.concurrency} calls at once. At a
          limit, calls are refused until the counter resets on the 1st or you upgrade; nothing is billed for Functions.
        </p>
      </div>
      {settings.suspended && (
        <p className="rounded-md border border-destructive/30 bg-destructive/[0.04] p-3 text-sm" role="alert">
          Functions is suspended for this project{settings.suspendedReason ? `: ${settings.suspendedReason}` : ''}. Contact support@talyasmart.com.
        </p>
      )}
      {!settings.planIncluded && <p className="text-sm text-muted-foreground">This team&apos;s plan does not include Functions.</p>}
      {settings.freeTier && settings.freeProjects && (
        <p className="text-xs text-muted-foreground">
          On the Free plan, Functions can be on in {settings.freeProjects.cap} projects per account ({settings.freeProjects.used} in other projects now).
        </p>
      )}
      <div className="flex items-center justify-between gap-4">
        <Label htmlFor="functions-enabled">Functions on for this project</Label>
        <Switch
          id="functions-enabled"
          checked={settings.enabled && !settings.suspended}
          onCheckedChange={(v) => void change(v)}
          disabled={saving || (blocked && !settings.enabled)}
          aria-label="Functions on for this project"
        />
      </div>
    </section>
  );
}
