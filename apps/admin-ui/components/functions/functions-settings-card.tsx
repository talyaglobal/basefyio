'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Loader2 } from 'lucide-react';
import { api } from '@/lib/api';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import type { FunctionsSettings } from '@/lib/functions';
import { errorText } from '@/lib/i18n/error-text';

const seconds = (ms: number) => String(Math.round(ms / 1000));

/**
 * Project settings: the Functions switch (Stage 19). Hidden while Functions is closed on the server (the settings
 * route answers 404). Every plan includes Functions with its limits; at a limit calls stop, nothing is billed.
 */
export function FunctionsSettingsCard({ projectId }: { projectId: string }) {
  const t = useTranslations('functionsSettings');
  const tErrors = useTranslations('errors');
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
        title: t('offTitle'),
        description: t('offDescription'),
        confirmText: t('offConfirm'),
      });
      if (!ok) return;
    }
    setSaving(true);
    try {
      setSettings(await api.functions.setEnabled(projectId, enabled));
      toast.success(enabled ? t('turnedOn') : t('turnedOff'));
    } catch (err) {
      toast.error(errorText(err, tErrors, { fallback: t('changeFailed') }));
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
          {t('title')}
          {saving && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
        </h2>
        <p className="text-sm text-muted-foreground">
          {t.rich('description', {
            code: (chunks) => <code>{chunks}</code>,
            address: '/functions/v1/<name>',
            plan: settings.planDisplayName ?? settings.planName,
            functions: l.functions,
            calls: l.invocationsMonth,
            seconds: seconds(l.wallClockMs),
            concurrency: l.concurrency,
          })}
        </p>
      </div>
      {settings.suspended && (
        <p className="rounded-md border border-destructive/30 bg-destructive/[0.04] p-3 text-sm" role="alert">
          {settings.suspendedReason
            ? t('suspendedReason', { reason: settings.suspendedReason, email: 'support@talyasmart.com' })
            : t('suspended', { email: 'support@talyasmart.com' })}
        </p>
      )}
      {!settings.planIncluded && <p className="text-sm text-muted-foreground">{t('notInPlan')}</p>}
      {settings.freeTier && settings.freeProjects && (
        <p className="text-xs text-muted-foreground">
          {t('freeTier', { cap: settings.freeProjects.cap, used: settings.freeProjects.used })}
        </p>
      )}
      <div className="flex items-center justify-between gap-4">
        <Label htmlFor="functions-enabled">{t('enabled')}</Label>
        <Switch
          id="functions-enabled"
          checked={settings.enabled && !settings.suspended}
          onCheckedChange={(v) => void change(v)}
          disabled={saving || (blocked && !settings.enabled)}
          aria-label={t('enabled')}
        />
      </div>
    </section>
  );
}
