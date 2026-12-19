'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Trash2 } from 'lucide-react';
import { api } from '@/lib/api';
import type { JobEmploymentType, JobPosting, JobPostingInput, JobWorkMode } from '@/lib/careers-types';
import {
  EMPLOYMENT_TYPES,
  WORK_MODES,
  dateInputToIso,
  isValidSlug,
  isoToDateInput,
  missingFieldsFromDetails,
  missingForPublish,
  publishHint,
  slugFromTitle,
} from '@/lib/careers-utils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { DateInput } from '@/components/ui/date-input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { Spinner, ErrorState } from '@/components/console/ui';
import { PostingStatusBadge, errorMessage } from './shared';

interface Form {
  slug: string;
  title: string;
  team: string;
  location: string;
  workMode: JobWorkMode | '';
  employmentType: JobEmploymentType;
  compensation: string;
  summary: string;
  about: string;
  responsibilities: string;
  requirements: string;
  niceToHave: string;
  offer: string;
  sortOrder: string;
  closesAt: string;
}

const EMPTY: Form = {
  slug: '',
  title: '',
  team: '',
  location: '',
  workMode: '',
  employmentType: 'FULL_TIME',
  compensation: '',
  summary: '',
  about: '',
  responsibilities: '',
  requirements: '',
  niceToHave: '',
  offer: '',
  sortOrder: '0',
  closesAt: '',
};

function toForm(p: JobPosting): Form {
  return {
    slug: p.slug,
    title: p.title,
    team: p.team,
    location: p.location ?? '',
    workMode: p.workMode ?? '',
    employmentType: p.employmentType,
    compensation: p.compensation ?? '',
    summary: p.summary,
    about: p.about,
    responsibilities: p.responsibilities,
    requirements: p.requirements,
    niceToHave: p.niceToHave ?? '',
    offer: p.offer ?? '',
    sortOrder: String(p.sortOrder ?? 0),
    closesAt: isoToDateInput(p.closesAt),
  };
}

const orNull = (v: string) => (v.trim() ? v.trim() : null);

function toInput(f: Form): JobPostingInput {
  return {
    slug: f.slug.trim() || undefined,
    title: f.title.trim(),
    team: f.team.trim(),
    location: orNull(f.location),
    workMode: f.workMode || null,
    employmentType: f.employmentType,
    compensation: orNull(f.compensation),
    summary: f.summary.trim(),
    about: f.about,
    responsibilities: f.responsibilities,
    requirements: f.requirements,
    niceToHave: orNull(f.niceToHave),
    offer: orNull(f.offer),
    sortOrder: Number.parseInt(f.sortOrder, 10) || 0,
    closesAt: dateInputToIso(f.closesAt),
  };
}

const MARKDOWN_HINT = 'Markdown: ## headings, - lists, **bold**, [links](https://example.com).';

function Field({
  id,
  label,
  error,
  hint,
  children,
}: {
  id: string;
  label: string;
  error?: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {error ? (
        <p id={`${id}-error`} role="alert" className="text-xs text-danger-text">
          {error}
        </p>
      ) : hint ? (
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

export function PostingEditor({
  target,
  onClose,
  onChanged,
}: {
  /** 'new', a posting id, or null when closed. */
  target: string | null;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [posting, setPosting] = useState<JobPosting | null>(null);
  const [form, setForm] = useState<Form>(EMPTY);
  const [slugTouched, setSlugTouched] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const isNew = target === 'new';
  const slugEditable = isNew || posting?.status === 'DRAFT';

  async function load(id: string) {
    setLoading(true);
    setLoadError(null);
    try {
      const p = await api.careers.posting(id);
      setPosting(p);
      setForm(toForm(p));
      setSlugTouched(true);
    } catch (err) {
      setLoadError(errorMessage(err, 'Could not load this posting'));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    setPosting(null);
    setErrors({});
    setLoadError(null);
    setSlugTouched(false);
    setForm(EMPTY);
    if (target && target !== 'new') void load(target);
  }, [target]);

  const set = <K extends keyof Form>(key: K, value: Form[K]) => {
    setForm((prev) => {
      const next = { ...prev, [key]: value };
      if (key === 'title' && !slugTouched && slugEditable) next.slug = slugFromTitle(String(value));
      return next;
    });
    setErrors((prev) => {
      if (!prev[key]) return prev;
      const { [key]: _drop, ...rest } = prev;
      return rest;
    });
  };

  /** Server-side field errors are shown inline; returns true when any were mapped. */
  function showFieldErrors(err: unknown): boolean {
    const mapped = missingFieldsFromDetails((err as { details?: unknown })?.details);
    if (Object.keys(mapped).length === 0) return false;
    setErrors(mapped);
    return true;
  }

  function localProblems(): Record<string, string> {
    const out: Record<string, string> = {};
    if (!form.title.trim()) out.title = 'Add a title';
    if (!form.team.trim()) out.team = 'Add a team';
    if (!form.summary.trim()) out.summary = 'Add a one-line summary';
    if (form.slug && !isValidSlug(form.slug)) out.slug = 'Use lower-case letters, numbers and single hyphens';
    if (!isNew && !form.slug) out.slug = 'Add a slug';
    return out;
  }

  /** Create or update. Returns the saved posting, or null when it failed (errors are shown). */
  async function save(): Promise<JobPosting | null> {
    // The API takes a draft with little in it, but title, team and summary are required columns.
    const local = localProblems();
    if (Object.keys(local).length) {
      setErrors(local);
      toast.error('Fix the highlighted fields first');
      return null;
    }
    try {
      const body = toInput(form);
      const saved = isNew
        ? await api.careers.createPosting(body)
        : await api.careers.updatePosting(posting!.id, slugEditable ? body : { ...body, slug: undefined });
      setPosting(saved);
      setForm(toForm(saved));
      setErrors({});
      onChanged();
      return saved;
    } catch (err) {
      if (!showFieldErrors(err)) toast.error(errorMessage(err, 'Could not save the posting'));
      else toast.error(errorMessage(err, 'Fix the highlighted fields'));
      return null;
    }
  }

  async function onSave() {
    setBusy('save');
    const wasNew = isNew;
    const saved = await save();
    setBusy(null);
    if (saved) {
      toast.success(wasNew ? 'Posting created as a draft' : 'Posting saved');
      if (wasNew) onClose();
    }
  }

  async function onPublish() {
    const ok = await confirmDialog({
      title: 'Publish posting',
      description: `"${form.title || 'This posting'}" goes live on the public careers page right away${
        posting ? '' : ' once it is saved'
      }. Visitors can apply only while "Accepting applications" is on.`,
      confirmText: 'Publish',
    });
    if (!ok) return;
    setBusy('publish');
    try {
      const saved = await save();
      if (!saved) return;
      try {
        await api.careers.publishPosting(saved.id);
      } catch (err) {
        const mapped = missingFieldsFromDetails((err as { details?: unknown })?.details);
        setErrors(mapped);
        toast.error(errorMessage(err, 'The posting is not ready to publish'));
        await load(saved.id);
        setErrors(mapped);
        return;
      }
      toast.success('Posting published');
      onChanged();
      onClose();
    } finally {
      setBusy(null);
    }
  }

  async function onClosePosting() {
    if (!posting) return;
    const ok = await confirmDialog({
      title: 'Close posting',
      description: 'The posting disappears from the public careers page and stops taking applications. You can reopen it later.',
      confirmText: 'Close posting',
      destructive: true,
    });
    if (!ok) return;
    setBusy('close');
    try {
      await api.careers.closePosting(posting.id);
      toast.success('Posting closed');
      onChanged();
      onClose();
    } catch (err) {
      toast.error(errorMessage(err, 'Could not close the posting'));
    } finally {
      setBusy(null);
    }
  }

  async function onReopen() {
    if (!posting) return;
    const ok = await confirmDialog({
      title: 'Reopen posting',
      description: 'The posting goes live again on the public careers page.',
      confirmText: 'Reopen',
    });
    if (!ok) return;
    setBusy('reopen');
    try {
      await api.careers.reopenPosting(posting.id);
      toast.success('Posting reopened');
      onChanged();
      onClose();
    } catch (err) {
      toast.error(errorMessage(err, 'Could not reopen the posting'));
    } finally {
      setBusy(null);
    }
  }

  async function onDelete() {
    if (!posting) return;
    const ok = await confirmDialog({
      title: 'Delete posting',
      description: `"${posting.title}" is removed from the careers page. Its applications are kept and still show the role title.`,
      confirmText: 'Delete posting',
      destructive: true,
    });
    if (!ok) return;
    setBusy('delete');
    try {
      await api.careers.deletePosting(posting.id);
      toast.success('Posting deleted');
      onChanged();
      onClose();
    } catch (err) {
      toast.error(errorMessage(err, 'Could not delete the posting'));
    } finally {
      setBusy(null);
    }
  }

  const draftNeeds = !posting || posting.status === 'DRAFT'
    ? missingForPublish({ ...form, location: form.location || null, workMode: form.workMode || null })
    : {};
  const needsList = Object.keys(draftNeeds);
  const status = posting?.status;
  const ready = !loading && !loadError;

  const textArea = (key: keyof Form, label: string, rows: number, optional = false) => (
    <Field id={`posting-${key}`} label={optional ? `${label} (optional)` : label} error={errors[key]} hint={MARKDOWN_HINT}>
      <Textarea
        id={`posting-${key}`}
        rows={rows}
        value={form[key]}
        onChange={(e) => set(key, e.target.value as never)}
        aria-invalid={!!errors[key]}
        aria-describedby={errors[key] ? `posting-${key}-error` : `posting-${key}-hint`}
      />
    </Field>
  );

  return (
    <Dialog open={!!target} onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-h-[94dvh] w-[95vw] max-w-3xl" aria-describedby="posting-editor-desc">
        <DialogHeader>
          <div className="flex flex-wrap items-center gap-2 pr-6">
            <DialogTitle>{isNew ? 'New posting' : posting ? posting.title : 'Posting'}</DialogTitle>
            {status && <PostingStatusBadge status={status} />}
          </div>
          <DialogDescription id="posting-editor-desc">
            {isNew
              ? 'Saved as a draft. Publish it when the role text is complete.'
              : status === 'PUBLISHED'
                ? 'Live on the careers page. Saving updates the public page.'
                : status === 'CLOSED'
                  ? 'Closed: not shown publicly. Reopen it to take applications again.'
                  : 'A draft is never public.'}
          </DialogDescription>
        </DialogHeader>

        {loading ? (
          <Spinner />
        ) : loadError ? (
          <ErrorState message={loadError} onRetry={target && target !== 'new' ? () => void load(target) : undefined} />
        ) : (
          <div className="space-y-4">
            {Object.keys(errors).length > 0 && (
              <div role="alert" className="rounded-md border border-danger-border bg-danger-subtle px-3 py-2 text-sm text-danger-text">
                Fix these fields: {Object.keys(errors).join(', ')}.
              </div>
            )}
            <div className="grid gap-4 sm:grid-cols-2">
              <Field id="posting-title" label="Title" error={errors.title}>
                <Input id="posting-title" value={form.title} maxLength={160} onChange={(e) => set('title', e.target.value)} aria-invalid={!!errors.title} />
              </Field>
              <Field
                id="posting-slug"
                label="Slug"
                error={errors.slug}
                hint={slugEditable ? 'Used in the public URL. Generated from the title until you edit it.' : 'Fixed once a posting has been published.'}
              >
                <Input
                  id="posting-slug"
                  value={form.slug}
                  maxLength={120}
                  disabled={!slugEditable}
                  onChange={(e) => {
                    setSlugTouched(true);
                    set('slug', e.target.value);
                  }}
                  aria-invalid={!!errors.slug}
                />
              </Field>
              <Field id="posting-team" label="Team" error={errors.team}>
                <Input id="posting-team" value={form.team} maxLength={80} onChange={(e) => set('team', e.target.value)} aria-invalid={!!errors.team} />
              </Field>
              <Field id="posting-location" label="Location" error={errors.location} hint="Required unless the work mode is Remote.">
                <Input id="posting-location" value={form.location} maxLength={160} onChange={(e) => set('location', e.target.value)} aria-invalid={!!errors.location} />
              </Field>
              <Field id="posting-workMode" label="Work mode" error={errors.workMode}>
                <Select value={form.workMode || 'none'} onValueChange={(v) => set('workMode', v === 'none' ? '' : (v as JobWorkMode))}>
                  <SelectTrigger id="posting-workMode">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">Not set</SelectItem>
                    {WORK_MODES.map((m) => (
                      <SelectItem key={m.value} value={m.value}>
                        {m.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <Field id="posting-employmentType" label="Employment type">
                <Select value={form.employmentType} onValueChange={(v) => set('employmentType', v as JobEmploymentType)}>
                  <SelectTrigger id="posting-employmentType">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {EMPLOYMENT_TYPES.map((m) => (
                      <SelectItem key={m.value} value={m.value}>
                        {m.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <Field id="posting-compensation" label="Compensation (optional)" error={errors.compensation} hint="Shown publicly as written.">
                <Input id="posting-compensation" value={form.compensation} maxLength={200} onChange={(e) => set('compensation', e.target.value)} />
              </Field>
              <Field id="posting-closesAt" label="Closes on (optional)" error={errors.closesAt} hint="Hidden from the public page after this date.">
                <DateInput id="posting-closesAt" value={form.closesAt} onChange={(v) => set('closesAt', v)} />
              </Field>
            </div>

            <Field
              id="posting-summary"
              label="Summary"
              error={errors.summary}
              hint={`One or two sentences shown in the list and in search results. ${form.summary.length}/300`}
            >
              <Textarea
                id="posting-summary"
                rows={2}
                maxLength={300}
                value={form.summary}
                onChange={(e) => set('summary', e.target.value)}
                aria-invalid={!!errors.summary}
                aria-describedby={errors.summary ? 'posting-summary-error' : 'posting-summary-hint'}
              />
            </Field>
            {textArea('about', 'About the role', 5)}
            {textArea('responsibilities', 'Responsibilities', 5)}
            {textArea('requirements', 'Requirements', 5)}
            {textArea('niceToHave', 'Nice to have', 3, true)}
            {textArea('offer', 'What we offer', 3, true)}

            <div className="max-w-40">
              <Field id="posting-sortOrder" label="Sort order" hint="Lower numbers come first.">
                <Input id="posting-sortOrder" type="number" inputMode="numeric" value={form.sortOrder} onChange={(e) => set('sortOrder', e.target.value)} />
              </Field>
            </div>

            {needsList.length > 0 && status !== 'PUBLISHED' && status !== 'CLOSED' && (
              <p className="text-xs text-muted-foreground">
                {publishHint(needsList)}
              </p>
            )}

            <div className="sticky -bottom-6 -mx-6 -mb-6 flex flex-wrap items-center gap-2 border-t bg-popover px-6 py-4">
              {posting && (
                <Button variant="destructive-outline" size="sm" loading={busy === 'delete'} disabled={!!busy && busy !== 'delete'} onClick={() => void onDelete()}>
                  <Trash2 aria-hidden />
                  Delete
                </Button>
              )}
              <div className="ml-auto flex flex-wrap items-center gap-2">
                {status === 'PUBLISHED' && (
                  <Button variant="outline" loading={busy === 'close'} disabled={!!busy && busy !== 'close'} onClick={() => void onClosePosting()}>
                    Close posting
                  </Button>
                )}
                {status === 'CLOSED' && (
                  <Button variant="outline" loading={busy === 'reopen'} disabled={!!busy && busy !== 'reopen'} onClick={() => void onReopen()}>
                    Reopen
                  </Button>
                )}
                <Button variant="secondary" loading={busy === 'save'} disabled={!ready || (!!busy && busy !== 'save')} onClick={() => void onSave()}>
                  {isNew ? 'Create draft' : 'Save'}
                </Button>
                {(isNew || status === 'DRAFT') && (
                  <Button loading={busy === 'publish'} disabled={!ready || (!!busy && busy !== 'publish')} onClick={() => void onPublish()}>
                    Publish
                  </Button>
                )}
              </div>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
