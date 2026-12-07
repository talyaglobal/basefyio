'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { CheckCircle2, Circle, Loader2, RotateCcw, Trash2, XCircle } from 'lucide-react';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import type { Project } from '@/lib/types';
import {
  PROVISIONING_POLL_MS,
  isSettingUp,
  setupElapsedSeconds,
  setupFailed,
  setupProgressLabel,
  setupSteps,
  stepStateLabel,
} from '@/lib/project-provisioning';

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
  const router = useRouter();
  const [current, setCurrent] = useState<Project>(project);
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState<'retry' | 'delete' | null>(null);
  const readyRef = useRef(onReady);
  readyRef.current = onReady;

  useEffect(() => setCurrent(project), [project]);

  const settingUp = isSettingUp(current.status);

  useEffect(() => {
    if (!settingUp) return;
    let cancelled = false;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    const poll = setInterval(async () => {
      try {
        const next = await api.projects.get(current.id);
        if (cancelled) return;
        if (next.status === 'PROVISIONING' || next.status === 'FAILED') {
          setCurrent(next);
          return;
        }
        toast.success(`Project "${next.name}" is ready`);
        readyRef.current(next);
      } catch {
        // A missed poll is retried on the next tick; the page never gives up on its own.
      }
    }, PROVISIONING_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(tick);
      clearInterval(poll);
    };
  }, [settingUp, current.id]);

  async function retry() {
    setBusy('retry');
    try {
      const p = await api.projects.retryProvisioning(current.id);
      setCurrent({ ...current, status: 'PROVISIONING', provisioning: p });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not retry the setup');
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    const yes = await confirmDialog({
      title: 'Delete this project?',
      description: `"${current.name}" could not be set up. Deleting it removes it at once; nothing goes to the trash.`,
      confirmText: 'Delete',
      destructive: true,
    });
    if (!yes) return;
    setBusy('delete');
    try {
      await api.projects.delete(current.id);
      toast.success('Project deleted');
      router.push('/dashboard/projects');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not delete the project');
      setBusy(null);
    }
  }

  const p = current.provisioning ?? null;
  const steps = setupSteps(p);
  const elapsed = setupElapsedSeconds(p, now);
  const failed = setupFailed(current.status);

  return (
    <div className="flex min-h-[60vh] items-center justify-center p-4">
      <div className="w-full max-w-lg rounded-lg border bg-card p-6 shadow-sm" role="status" aria-live="polite">
        <div className="mb-1 text-xs uppercase tracking-wide text-muted-foreground">{current.name}</div>
        <h2 className="text-xl font-semibold">
          {failed ? 'Project setup failed' : 'Setting up your project'}
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {failed
            ? 'Nothing was left behind: everything created for this project was removed.'
            : `This usually takes under a minute. You can leave this page; the project keeps being set up. ${setupProgressLabel(p)}${elapsed !== null ? ` · ${elapsed}s` : ''}.`}
        </p>

        <ol className="mt-5 space-y-3">
          {steps.map((s) => (
            <li key={s.key} className="flex items-start gap-3">
              <span className="mt-0.5">
                {s.state === 'done' ? (
                  <CheckCircle2 className="h-5 w-5 text-green-600" aria-hidden />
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
                  <span className="text-sm font-medium">{s.label}</span>
                  <span className="text-xs text-muted-foreground">{stepStateLabel(s.state)}</span>
                </div>
                <div className="text-xs text-muted-foreground">{s.description}</div>
              </div>
            </li>
          ))}
        </ol>

        {failed && (
          <>
            <div className="mt-5 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
              {p?.error ?? 'Project setup failed.'}
            </div>
            <div className="mt-5 flex flex-wrap gap-2">
              <Button onClick={retry} disabled={busy !== null}>
                {busy === 'retry' ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <RotateCcw className="mr-2 h-4 w-4" />}
                Retry setup
              </Button>
              <Button variant="outline" onClick={remove} disabled={busy !== null || current.canManage === false}>
                {busy === 'delete' ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Trash2 className="mr-2 h-4 w-4" />}
                Delete project
              </Button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
