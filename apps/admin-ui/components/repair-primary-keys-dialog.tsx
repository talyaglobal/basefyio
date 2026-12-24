'use client';

import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { errorText } from '@/lib/i18n/error-text';
import type { Translator } from '@/lib/i18n/translator';
import { api } from '@/lib/api';
import { latestRequest } from '@/lib/latest-request';
import type { PrimaryKeyRepairResult, PrimaryKeyRepairSummary } from '@/lib/types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { PasswordInput } from '@/components/ui/password-input';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import { KeyRound, Loader2 } from 'lucide-react';
import type { ServerTexts } from '@/lib/i18n/server-texts';
import { useServerTexts } from '@/lib/i18n/use-server-texts';

export interface RepairPrimaryKeysDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: string;
  projectName: string;
  /** Called after keys were added, so the caller can refresh what it shows. */
  onRepaired?: () => void;
}

function describe(r: PrimaryKeyRepairResult, t: Translator<'tableKeys.result'>, texts: ServerTexts): string {
  const reason = r.error && texts.text(r.error, r.errorCode);
  const columns = r.columns.join(', ');
  switch (r.status) {
    case 'present':
      return t('present');
    case 'would_add':
      return t('wouldAdd', { columns });
    case 'added':
      return t('added', { columns });
    case 'no_source_key':
      return t('noSourceKey');
    case 'column_missing':
      return reason || t('columnMissing');
    case 'not_unique': {
      const { duplicateGroups: groups, nullRows: rows } = r;
      if (groups && rows) return t('notUniqueBoth', { columns, groups, rows });
      if (groups) return t('notUniqueGroups', { columns, groups });
      if (rows) return t('notUniqueNulls', { columns, rows });
      return t('notUnique', { columns });
    }
    case 'failed':
      return reason || t('failed');
    case 'pending':
      return t('pending');
  }
}

function tone(r: PrimaryKeyRepairResult): string {
  switch (r.status) {
    case 'added':
    case 'would_add':
      return 'text-success-text';
    case 'not_unique':
    case 'failed':
    case 'column_missing':
      return 'text-warning-text';
    default:
      return 'text-muted-foreground';
  }
}

/**
 * Preview, then apply: the source's primary keys on tables imported without one.
 *
 * The credentials are entered again because the platform keeps neither the
 * source URL nor its keys. Preview runs no DDL and lists what would happen per
 * table; Apply adds the keys the preview said it could.
 */
export function RepairPrimaryKeysDialog({
  open,
  onOpenChange,
  projectId,
  projectName,
  onRepaired,
}: RepairPrimaryKeysDialogProps) {
  const t = useTranslations('tableKeys');
  const serverTexts = useServerTexts();
  const tResult = useTranslations('tableKeys.result');
  const tErrors = useTranslations('errors');
  const [supabaseUrl, setSupabaseUrl] = useState('');
  const [serviceRoleKey, setServiceRoleKey] = useState('');
  const [databasePassword, setDatabasePassword] = useState('');
  const [busy, setBusy] = useState<'preview' | 'apply' | null>(null);
  const [preview, setPreview] = useState<PrimaryKeyRepairSummary | null>(null);
  const [applied, setApplied] = useState<PrimaryKeyRepairSummary | null>(null);

  const canSubmit = supabaseUrl.trim() !== '' && serviceRoleKey.trim() !== '' && busy === null;

  // A preview answers for the source it was asked about: after an edit it is dropped.
  const previews = useRef(latestRequest());

  function reset() {
    previews.current.next();
    setPreview(null);
    setApplied(null);
  }

  async function run(dryRun: boolean) {
    const newest = previews.current.next();
    setBusy(dryRun ? 'preview' : 'apply');
    try {
      const summary = await api.projects.repairSupabaseImportKeys(projectId, {
        supabaseUrl: supabaseUrl.trim().replace(/\/+$/, ''),
        serviceRoleKey: serviceRoleKey.trim(),
        ...(databasePassword.trim() ? { databasePassword: databasePassword.trim() } : {}),
        dryRun,
      });
      if (dryRun) {
        if (!newest()) return;
        setPreview(summary);
        setApplied(null);
        if (summary.wouldAdd === 0) {
          toast.message(t('nothing'), {
            description:
              summary.examined === 0
                ? t('allKeyed')
                : t('noneKeyable'),
          });
        }
      } else {
        setApplied(summary);
        if (summary.added > 0) {
          toast.success(t('added', { count: summary.added }));
          onRepaired?.();
        }
        if (summary.pending > 0) {
          toast.message(t('waiting', { count: summary.pending }), {
            description: t('waitingHint'),
          });
        }
        if (summary.failed > 0) {
          toast.warning(t('notKeyed', { count: summary.failed }));
        }
      }
    } catch (err) {
      toast.error(errorText(err, tErrors, { fallback: t('failed') }));
    } finally {
      setBusy(null);
    }
  }

  const shown = applied ?? preview;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) reset();
        onOpenChange(next);
      }}
    >
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <div className="flex items-center gap-2">
            <KeyRound className="h-5 w-5 text-primary" />
            <DialogTitle>{t('title')}</DialogTitle>
          </div>
          <DialogDescription>
            {t.rich('description', {
              name: projectName,
              project: (chunks) => <span className="font-medium text-foreground">{chunks}</span>,
            })}
          </DialogDescription>
        </DialogHeader>

        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (canSubmit) void run(true);
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="repair-supabase-url">{t('url')}</Label>
            <Input
              id="repair-supabase-url"
              type="url"
              value={supabaseUrl}
              onChange={(e) => {
                setSupabaseUrl(e.target.value);
                reset();
              }}
              placeholder="https://xyzproject.supabase.co"
              required
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="repair-service-key">{t('serviceKey')}</Label>
            <PasswordInput
              id="repair-service-key"
              value={serviceRoleKey}
              onChange={(e) => {
                setServiceRoleKey(e.target.value);
                reset();
              }}
              placeholder="eyJhbGciOiJIUzI1NiIs..."
              name="supabase-service-role"
              autoComplete="new-password"
              spellCheck={false}
              data-1p-ignore
              data-lpignore="true"
              required
            />
            <p className="text-xs text-muted-foreground">
              {t('serviceKeyHint')}
            </p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="repair-db-password">{t('password')}</Label>
            <PasswordInput
              id="repair-db-password"
              value={databasePassword}
              onChange={(e) => {
                setDatabasePassword(e.target.value);
                reset();
              }}
              name="supabase-db-password"
              autoComplete="new-password"
              spellCheck={false}
              data-1p-ignore
              data-lpignore="true"
            />
          </div>

          {shown && (
            <div className="space-y-2 rounded-lg border bg-muted/30 p-3">
              <p className="text-xs font-medium">
                {applied
                  ? t(applied.pending ? 'summary.appliedPending' : 'summary.applied', {
                      added: String(applied.added),
                      skipped: String(applied.skipped),
                      failed: String(applied.failed),
                      pending: String(applied.pending),
                    })
                  : t('summary.preview', {
                      toAdd: String(shown.wouldAdd),
                      skipped: String(shown.skipped),
                      examined: String(shown.examined),
                    })}
              </p>
              {shown.results.length === 0 ? (
                <p className="text-xs text-muted-foreground">{t('allKeyed')}</p>
              ) : (
                <ul className="max-h-56 space-y-1 overflow-y-auto text-xs" aria-label={t('results')}>
                  {shown.results.map((r) => (
                    <li key={r.table} className="flex flex-wrap items-baseline gap-x-2 border-b border-border/60 py-1 last:border-0">
                      <span className="font-mono text-xs">{r.table}</span>
                      <span className={cn('min-w-0 break-words', tone(r))}>{describe(r, tResult, serverTexts)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          <DialogFooter className="gap-2 sm:gap-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy !== null}>
              {t('close')}
            </Button>
            <Button type="submit" variant={preview && !applied ? 'outline' : 'default'} disabled={!canSubmit}>
              {busy === 'preview' ? (
                <>
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                  {t('checking')}
                </>
              ) : (
                t('preview')
              )}
            </Button>
            <Button
              type="button"
              disabled={!canSubmit || !preview || preview.wouldAdd === 0 || !!applied}
              onClick={() => void run(false)}
            >
              {busy === 'apply' ? (
                <>
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                  {t('applying')}
                </>
              ) : (
                preview?.wouldAdd ? t('applyCount', { count: String(preview.wouldAdd) }) : t('apply')
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
