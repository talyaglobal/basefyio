'use client';

import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Download, ExternalLink, FileText, Star, Trash2 } from 'lucide-react';
import { api } from '@/lib/api';
import type { JobApplication, JobApplicationEvent, JobApplicationStatus } from '@/lib/careers-types';
import {
  APPLICATION_STATUSES,
  applicationStatusLabel,
  formatFileSize,
  retentionLabel,
  safeHttpUrl,
} from '@/lib/careers-utils';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { Spinner, ErrorState } from '@/components/console/ui';
import { formatDateTime, timeAgo } from '@/components/console/format';
import { cn } from '@/lib/utils';
import { Fact, errorMessage } from './shared';

function ExternalLinkText({ label, value }: { label: string; value: string | null }) {
  if (!value) return null;
  const href = safeHttpUrl(value);
  return (
    <Fact label={label}>
      {href ? (
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex max-w-full items-center gap-1 break-all text-link hover:underline"
        >
          {value}
          <ExternalLink className="size-3 shrink-0" aria-hidden />
        </a>
      ) : (
        value
      )}
    </Fact>
  );
}

function Answer({ label, value }: { label: string; value: string | null }) {
  if (!value) return null;
  return (
    <div>
      <h4 className="text-xs font-medium text-muted-foreground">{label}</h4>
      <p className="mt-1 whitespace-pre-wrap break-words text-sm text-foreground">{value}</p>
    </div>
  );
}

function eventLine(e: JobApplicationEvent): string {
  if (e.kind === 'status') {
    const to = e.toStatus ? applicationStatusLabel(e.toStatus) : '';
    const from = e.fromStatus ? applicationStatusLabel(e.fromStatus) : '';
    return from ? `Status changed from ${from} to ${to}` : `Status set to ${to}`;
  }
  if (e.kind === 'rating') return e.body ? `Rating set to ${e.body} of 5` : 'Rating changed';
  if (e.kind === 'created') return 'Application received';
  return e.body ?? e.kind;
}

export function ApplicationDialog({
  applicationId,
  onClose,
  onChanged,
  onDeleted,
}: {
  applicationId: string | null;
  onClose: () => void;
  onChanged: (next: JobApplication) => void;
  onDeleted: (id: string) => void;
}) {
  const [app, setApp] = useState<JobApplication | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState('');

  const load = useCallback(async (id: string, quiet = false) => {
    if (!quiet) setLoading(true);
    setError(null);
    try {
      const next = await api.careers.application(id);
      setApp(next);
      return next;
    } catch (err) {
      setError(errorMessage(err, 'Could not load this application'));
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    setApp(null);
    setNote('');
    if (applicationId) void load(applicationId);
  }, [applicationId, load]);

  /** Runs a change that answers the full application, shows it and tells the list. */
  async function mutate(kind: string, run: () => Promise<JobApplication>, done: string): Promise<boolean> {
    if (!app) return false;
    setBusy(kind);
    try {
      const next = await run();
      setApp(next);
      toast.success(done);
      onChanged(next);
      return true;
    } catch (err) {
      toast.error(errorMessage(err, 'That did not work'));
      return false;
    } finally {
      setBusy(null);
    }
  }

  async function downloadCv() {
    if (!app) return;
    setBusy('cv');
    try {
      const { blob, filename } = await api.careers.cv(app.id);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = app.cvFileName || filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      toast.error(errorMessage(err, 'Could not download the CV'));
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    if (!app) return;
    const ok = await confirmDialog({
      title: 'Delete application',
      description: `This permanently deletes ${app.fullName}'s application ${app.reference}, the CV and the history. It cannot be undone.`,
      confirmText: 'Delete application',
      destructive: true,
    });
    if (!ok) return;
    setBusy('delete');
    try {
      await api.careers.deleteApplication(app.id);
      toast.success(`Application ${app.reference} deleted`);
      onDeleted(app.id);
    } catch (err) {
      toast.error(errorMessage(err, 'Could not delete the application'));
    } finally {
      setBusy(null);
    }
  }

  const notes = (app?.events ?? []).filter((e) => e.kind === 'note');
  const history = (app?.events ?? []).filter((e) => e.kind !== 'note');

  return (
    <Dialog open={!!applicationId} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[92dvh] w-[95vw] max-w-4xl" aria-describedby="application-dialog-desc">
        <DialogHeader>
          <DialogTitle>{app ? app.fullName : 'Application'}</DialogTitle>
          <DialogDescription id="application-dialog-desc">
            {app ? `${app.reference} · ${app.postingTitle} · received ${formatDateTime(app.createdAt)}` : 'Loading the application'}
          </DialogDescription>
        </DialogHeader>

        {loading ? (
          <Spinner />
        ) : error ? (
          <ErrorState message={error} onRetry={applicationId ? () => void load(applicationId) : undefined} />
        ) : app ? (
          <div className="grid gap-6 md:grid-cols-[minmax(0,1fr)_16rem]">
            <div className="min-w-0 space-y-5">
              <dl className="grid gap-3 sm:grid-cols-2">
                <Fact label="E-mail">
                  <a href={`mailto:${app.email}`} className="break-all text-link hover:underline">
                    {app.email}
                  </a>
                </Fact>
                <Fact label="Phone">{app.phone}</Fact>
                <Fact label="Location">{app.location}</Fact>
                <Fact label="Could start">{app.availability}</Fact>
                <ExternalLinkText label="GitHub" value={app.githubUrl} />
                <ExternalLinkText label="LinkedIn" value={app.linkedinUrl} />
                <ExternalLinkText label="Website" value={app.websiteUrl} />
                <Fact label="Heard about basefyio from">{app.heardFrom}</Fact>
              </dl>

              <div className="space-y-4 border-t pt-4">
                <Answer label="Something they built and are proud of" value={app.proudOf} />
                <Answer label="What they would like to work on" value={app.interest} />
                <Answer label="Anything else we should know" value={app.note} />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border px-3 py-2.5">
                <div className="flex min-w-0 items-center gap-2 text-sm">
                  <FileText className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                  {app.cvFileName ? (
                    <span className="min-w-0 truncate" title={app.cvFileName}>
                      {app.cvFileName}
                      {app.cvSize ? <span className="text-muted-foreground"> · {formatFileSize(app.cvSize)}</span> : null}
                    </span>
                  ) : (
                    <span className="text-muted-foreground">No CV on file</span>
                  )}
                </div>
                {app.cvFileName && (
                  <Button variant="outline" size="sm" loading={busy === 'cv'} onClick={() => void downloadCv()}>
                    <Download aria-hidden />
                    Download CV
                  </Button>
                )}
              </div>

              <div className="text-xs text-muted-foreground">
                Privacy notice v{app.consentNoticeVersion} accepted {formatDateTime(app.consentNoticeAt)}.{' '}
                {app.talentPoolConsent ? 'Agreed to be kept in the talent pool. ' : 'Not in the talent pool. '}
                Retention: {retentionLabel(app.retainUntil).toLowerCase()} ({formatDateTime(app.retainUntil)}).
              </div>
            </div>

            <div className="min-w-0 space-y-5">
              <div className="space-y-1.5">
                <Label htmlFor="application-status">Status</Label>
                <Select
                  value={app.status}
                  disabled={busy === 'status'}
                  onValueChange={(v) =>
                    void mutate(
                      'status',
                      () => api.careers.updateApplication(app.id, { status: v as JobApplicationStatus }),
                      `Status changed to ${applicationStatusLabel(v as JobApplicationStatus)}`,
                    )
                  }
                >
                  <SelectTrigger id="application-status">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {APPLICATION_STATUSES.map((s) => (
                      <SelectItem key={s} value={s}>
                        {applicationStatusLabel(s)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <span id="application-rating-label" className="text-sm font-medium leading-none">
                  Rating
                </span>
                <div className="flex items-center gap-0.5" role="group" aria-labelledby="application-rating-label">
                  {[1, 2, 3, 4, 5].map((n) => (
                    <Button
                      key={n}
                      variant="ghost"
                      size="icon-sm"
                      aria-label={app.rating === n ? `Clear the ${n} of 5 rating` : `Rate ${n} of 5`}
                      aria-pressed={app.rating === n}
                      disabled={busy === 'rating'}
                      onClick={() =>
                        void mutate(
                          'rating',
                          () => api.careers.updateApplication(app.id, { rating: app.rating === n ? null : n }),
                          app.rating === n ? 'Rating cleared' : `Rated ${n} of 5`,
                        )
                      }
                    >
                      <Star
                        className={cn('size-4', (app.rating ?? 0) >= n ? 'fill-current text-gold-text' : 'text-muted-foreground')}
                        aria-hidden
                      />
                    </Button>
                  ))}
                  <span className="ml-2 text-xs text-muted-foreground">{app.rating ? `${app.rating}/5` : 'Not rated'}</span>
                </div>
              </div>

              <div className="space-y-2">
                <Label htmlFor="application-note">Notes</Label>
                <Textarea
                  id="application-note"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Add a note for the team"
                  rows={3}
                  maxLength={4000}
                />
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={!note.trim()}
                  loading={busy === 'note'}
                  onClick={() =>
                    void mutate('note', () => api.careers.addNote(app.id, note.trim()), 'Note added').then((ok) => ok && setNote(''))
                  }
                >
                  Add note
                </Button>
                {notes.length === 0 ? (
                  <p className="text-xs text-muted-foreground">No notes yet.</p>
                ) : (
                  <ul className="space-y-2">
                    {notes.map((n) => (
                      <li key={n.id} className="rounded-md border bg-muted/40 px-3 py-2">
                        <p className="whitespace-pre-wrap break-words text-sm">{n.body}</p>
                        <p className="mt-1 text-xs text-muted-foreground" title={formatDateTime(n.createdAt)}>
                          {n.actorName ?? 'Team'} · {timeAgo(n.createdAt)}
                        </p>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="space-y-2">
                <h4 className="text-sm font-medium">History</h4>
                {history.length === 0 ? (
                  <p className="text-xs text-muted-foreground">No history yet.</p>
                ) : (
                  <ol className="space-y-1.5">
                    {history.map((e) => (
                      <li key={e.id} className="text-xs">
                        <span className="text-foreground">{eventLine(e)}</span>
                        <span className="block text-muted-foreground" title={formatDateTime(e.createdAt)}>
                          {e.actorName ? `${e.actorName} · ` : ''}
                          {timeAgo(e.createdAt)}
                        </span>
                      </li>
                    ))}
                  </ol>
                )}
              </div>

              <div className="border-t pt-4">
                <Button
                  variant="destructive-outline"
                  size="sm"
                  className="w-full"
                  loading={busy === 'delete'}
                  onClick={() => void remove()}
                >
                  <Trash2 aria-hidden />
                  Delete application
                </Button>
              </div>
            </div>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
