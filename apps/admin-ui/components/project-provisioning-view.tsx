'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { CheckCircle2, Circle, Loader2, RotateCcw, Trash2, XCircle } from 'lucide-react';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { errorText } from '@/lib/i18n/error-text';
import type { Project } from '@/lib/types';
import {
  PROVISIONING_POLL_MS,
  isSettingUp,
  setupFailed,
  setupProgress,
  setupSteps,
} from '@/lib/project-provisioning';
import { useServerTexts } from '@/lib/i18n/use-server-texts';

/**
 * Async create (#331): the project page while the project is being set up. Polls the project
 * every 2 s, lists the steps (database, authentication, API) with live state, hands the ready
 * project back when it is ACTIVE, and shows the reason with Retry and Delete when it FAILED.
 */
export function ProjectProvisioningView({
  project,
  onReady,
}: {
  project: Project;
  onReady: (project: Project) => void;
}) {
  const t = useTranslations('projectsSetup');
  const tErrors = useTranslations('errors');
  // Read by the poll: as a dependency, `t` would start it again after a change of language.
  const text = useRef(t);
  text.current = t;
  const router = useRouter();
  const [current, setCurrent] = useState<Project>(project);
  const [busy, setBusy] = useState<'retry' | 'delete' | null>(null);
  const readyRef = useRef(onReady);
  readyRef.current = onReady;

  useEffect(() => setCurrent(project), [project]);

  const settingUp = isSettingUp(current.status);

  useEffect(() => {
    if (!settingUp) return;
    let cancelled = false;
    const poll = setInterval(async () => {
      try {
        const next = await api.projects.get(current.id);
        if (cancelled) return;
        if (next.status === 'PROVISIONING' || next.status === 'FAILED') {
          setCurrent(next);
          return;
        }
        toast.success(text.current('ready', { name: next.name }));
        readyRef.current(next);
      } catch {
        // A missed poll is retried on the next tick; the page never gives up on its own.
      }
    }, PROVISIONING_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(poll);
    };
  }, [settingUp, current.id]);

  async function retry() {
    setBusy('retry');
    try {
      const p = await api.projects.retryProvisioning(current.id);
      setCurrent({ ...current, status: 'PROVISIONING', provisioning: p });
    } catch (err) {
      toast.error(errorText(err, tErrors, { fallback: t('retryFailed') }));
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    const yes = await confirmDialog({
      title: t('delete.title'),
      description: t('delete.description', { name: current.name }),
      confirmText: t('delete.confirm'),
      destructive: true,
    });
    if (!yes) return;
    setBusy('delete');
    try {
      await api.projects.delete(current.id);
      toast.success(t('delete.done'));
      router.push('/dashboard/projects');
    } catch (err) {
      toast.error(errorText(err, tErrors, { fallback: t('delete.failed') }));
      setBusy(null);
    }
  }

  const p = current.provisioning ?? null;
  const steps = setupSteps(p);
  const failed = setupFailed(current.status);
  const texts = useServerTexts(failed);

  return (
    <div className="absolute inset-0 flex items-center justify-center overflow-y-auto p-4">
      <div className="w-full max-w-lg rounded-lg border bg-card p-6" role="status" aria-live="polite">
        <div className="mb-1 text-xs text-muted-foreground">{current.name}</div>
        <h2 className="text-xl font-semibold">
          {failed ? t('failedTitle') : t('title')}
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {failed
            ? t('failedDescription')
            : t('progress', setupProgress(p))}
        </p>

        <ol className="mt-5 space-y-3">
          {steps.map((s) => (
            <li key={s.key} className="flex items-start gap-3">
              <span className="mt-0.5">
                {s.state === 'done' ? (
                  <CheckCircle2 className="h-5 w-5 text-success-text" aria-hidden />
                ) : s.state === 'running' ? (
                  <Loader2 className="h-5 w-5 animate-spin text-primary" aria-hidden />
                ) : s.state === 'failed' ? (
                  <XCircle className="h-5 w-5 text-destructive" aria-hidden />
                ) : (
                  <Circle className="h-5 w-5 text-muted-foreground" aria-hidden />
                )}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-medium">{t.has(`steps.${s.key}.label`) ? t(`steps.${s.key}.label`) : s.label}</span>
                  <span className="text-xs text-muted-foreground">{t.has(`state.${s.state}`) ? t(`state.${s.state}`) : t('state.pending')}</span>
                </div>
                <div className="text-xs text-muted-foreground">{t.has(`steps.${s.key}.description`) ? t(`steps.${s.key}.description`) : ''}</div>
              </div>
            </li>
          ))}
        </ol>

        {failed && (
          <>
            <div className="mt-5 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
              {p?.error ? texts.text(p.error, p.errorCode) : t('failedReason')}
            </div>
            <div className="mt-5 flex flex-wrap gap-2">
              <Button onClick={retry} disabled={busy !== null}>
                {busy === 'retry' ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <RotateCcw className="mr-2 h-4 w-4" />}
                {t('retry')}
              </Button>
              <Button variant="outline" onClick={remove} disabled={busy !== null || current.canManage === false}>
                {busy === 'delete' ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Trash2 className="mr-2 h-4 w-4" />}
                {t('delete.button')}
              </Button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
