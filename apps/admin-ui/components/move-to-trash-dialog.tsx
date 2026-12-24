'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { errorText } from '@/lib/i18n/error-text';
import { markMovedToTrash } from '@/lib/moved-to-trash';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

/**
 * Why a project is deleted. `sent` goes with the request and is what the console's Deletion Reasons
 * shows, so it stays English in every language; the reader sees the message `trash.reasons.<code>`.
 */
export const DELETE_REASONS = [
  { code: 'performance', sent: 'Performance or reliability insufficient.' },
  { code: 'trust', sent: 'I lost trust in the company or its future direction.' },
  { code: 'exploring', sent: 'I was just exploring, or it was a hobby/student project.' },
  { code: 'cancelled', sent: 'My project was cancelled or put on hold.' },
  { code: 'support', sent: 'I was not satisfied with the customer support I received.' },
  { code: 'pricing_unpredictable', sent: 'The pricing is unpredictable and hard to budget for.' },
  { code: 'too_expensive', sent: 'Too expensive' },
  { code: 'missing_feature', sent: 'basefyio is missing a specific feature I need.' },
  { code: 'company_closed', sent: 'My company went out of business or was acquired.' },
  { code: 'difficult', sent: 'I found it difficult to use or build with.' },
  { code: 'none', sent: 'None of the above' },
] as const;

/** How long a project stays in trash before it is purged. One figure for every screen (#28). */
export const TRASH_RETENTION_HOURS = 24;

/**
 * The one "move a project to trash" dialog (#28), used from the project Overview,
 * the Projects list menu and project Settings: the same retention, a reason,
 * the project name typed to confirm, and a red button.
 */
export function MoveToTrashDialog({
  project,
  open,
  onOpenChange,
  onMoved,
}: {
  project: { id: string; name: string } | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onMoved: (projectId: string) => void;
}) {
  const t = useTranslations('trash.dialog');
  const tReasons = useTranslations('trash.reasons');
  const tErrors = useTranslations('errors');
  // '' = no reason chosen; stored apart from "None of the above" (#190).
  const [reason, setReason] = useState<string>('');
  const [details, setDetails] = useState('');
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  // A parent's live preview branches go to the trash with it (#178); name them before the click.
  const [branches, setBranches] = useState<{ id: string; branchName: string }[]>([]);

  useEffect(() => {
    if (open) {
      setReason('');
      setDetails('');
      setTyped('');
    }
  }, [open, project?.id]);

  useEffect(() => {
    setBranches([]);
    if (!open || !project?.id) return;
    let cancelled = false;
    api.projects
      .listBranches(project.id)
      .then((rows) => {
        if (!cancelled) setBranches(rows.map((b) => ({ id: b.id, branchName: b.branchName })));
      })
      // A branch itself, or a project the list cannot be read for: no warning to add.
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [open, project?.id]);

  if (!project) return null;
  const matches = typed.trim() === project.name;

  const submit = async () => {
    if (!matches || busy) return;
    setBusy(true);
    markMovedToTrash(project.id, true);
    try {
      const picked = DELETE_REASONS.find((r) => r.code === reason);
      await api.projects.delete(project.id, {
        reasonCode: picked ? picked.code : undefined,
        reasonLabel: picked ? picked.sent : undefined,
        details: details.trim() || undefined,
      });
      toast.success(t('moved', { name: project.name }), { id: `moved-to-trash-${project.id}` });
      onOpenChange(false);
      onMoved(project.id);
    } catch (err: any) {
      markMovedToTrash(project.id, false);
      toast.error(errorText(err, tErrors, { fallback: t('failed') }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !busy && onOpenChange(v)}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t('title', { name: project.name })}</DialogTitle>
          <DialogDescription>
            {t('description', { hours: TRASH_RETENTION_HOURS })}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="rounded-md border border-danger-border bg-danger-subtle p-3 text-sm text-danger-text">
            {t('warning', { hours: TRASH_RETENTION_HOURS, name: project.name })}
          </div>

          {branches.length > 0 && (
            <div
              role="alert"
              className="rounded-md border border-warning-border bg-warning-subtle p-3 text-sm text-warning-text"
            >
              <p className="font-medium">
                {t('branches', { count: branches.length })}
              </p>
              <ul className="mt-1 list-disc pl-5">
                {branches.map((b) => (
                  <li key={b.id} className="font-mono text-xs">
                    {b.branchName}
                  </li>
                ))}
              </ul>
              <p className="mt-1 text-xs">{t('branchesNote')}</p>
            </div>
          )}

          <div className="space-y-2">
            <p className="text-sm font-semibold">{t('why')}</p>
            <div className="flex flex-wrap gap-2">
              {DELETE_REASONS.map((r) => (
                <button
                  key={r.code}
                  type="button"
                  onClick={() => setReason(reason === r.code ? '' : r.code)}
                  aria-pressed={reason === r.code}
                  className={`rounded-md border px-2.5 py-1.5 text-xs transition-colors ${
                    reason === r.code ? 'border-primary bg-selected text-foreground' : 'text-muted-foreground hover:bg-accent'
                  }`}
                >
                  {tReasons(r.code)}
                </button>
              ))}
            </div>
            {reason !== 'none' && (
              <textarea
                value={details}
                onChange={(e) => setDetails(e.target.value)}
                aria-label={t('details')}
                className="min-h-20 w-full rounded-md border bg-background px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                placeholder={t('detailsPlaceholder')}
              />
            )}
          </div>

          <div className="space-y-2">
            <label htmlFor="trash-confirm-name" className="text-sm font-medium">
              {t.rich('typeName', { name: project.name, strong: (words) => <span className="font-semibold">{words}</span> })}
            </label>
            <Input
              id="trash-confirm-name"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              placeholder={t('namePlaceholder')}
              autoComplete="off"
            />
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            {t('cancel')}
          </Button>
          <Button variant="destructive" onClick={submit} disabled={busy || !matches}>
            {busy ? t('moving') : t('confirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
