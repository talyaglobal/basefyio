'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { errorText } from '@/lib/i18n/error-text';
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
  slugFromTitle,
  type PublishProblem,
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
import { PostingStatusBadge, useCareersText } from './shared';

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
  const t = useTranslations('consoleCareers.editor');
  const tProblem = useTranslations('consoleCareers.fieldError');
  const tErrors = useTranslations('errors');
  const text = useCareersText();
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
      setLoadError(errorText(err, tErrors, { fallback: t('loadFailed') }));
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

  const problemTexts = (problems: Record<string, PublishProblem>): Record<string, string> =>
    Object.fromEntries(Object.entries(problems).map(([field, problem]) => [field, tProblem(problem)]));

  /** Server-side field errors are shown inline; returns true when any were mapped. */
  function showFieldErrors(err: unknown): boolean {
    const mapped = missingFieldsFromDetails((err as { details?: unknown })?.details);
    if (Object.keys(mapped).length === 0) return false;
    setErrors(problemTexts(mapped));
    return true;
  }

  function localProblems(): Record<string, string> {
    const out: Record<string, string> = {};
    if (!form.title.trim()) out.title = t('addTitle');
    if (!form.team.trim()) out.team = t('addTeam');
    if (!form.summary.trim()) out.summary = t('addSummary');
    if (form.slug && !isValidSlug(form.slug)) out.slug = t('badSlug');
    if (!isNew && !form.slug) out.slug = t('addSlug');
    return out;
  }

  /** Create or update. Returns the saved posting, or null when it failed (errors are shown). */
  async function save(): Promise<JobPosting | null> {
    // The API takes a draft with little in it, but title, team and summary are required columns.
    const local = localProblems();
    if (Object.keys(local).length) {
      setErrors(local);
      toast.error(t('fixFirst'));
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
      if (!showFieldErrors(err)) toast.error(errorText(err, tErrors, { fallback: t('saveFailed') }));
      else toast.error(errorText(err, tErrors, { fallback: t('fix') }));
      return null;
    }
  }

  async function onSave() {
    setBusy('save');
    const wasNew = isNew;
    const saved = await save();
    setBusy(null);
    if (saved) {
      toast.success(wasNew ? t('createdDraft') : t('saved'));
      if (wasNew) onClose();
    }
  }

  async function onPublish() {
    const ok = await confirmDialog({
      title: t('publishDialog.title'),
      description: t('publishDialog.description', { title: form.title || t('thisPosting'), saved: posting ? 'yes' : 'no' }),
      confirmText: t('publishDialog.confirm'),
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
        setErrors(problemTexts(mapped));
        toast.error(errorText(err, tErrors, { fallback: t('notReady') }));
        await load(saved.id);
        setErrors(problemTexts(mapped));
        return;
      }
      toast.success(t('published'));
      onChanged();
      onClose();
    } finally {
      setBusy(null);
    }
  }

  async function onClosePosting() {
    if (!posting) return;
    const ok = await confirmDialog({
      title: t('closeDialog.title'),
      description: t('closeDialog.description'),
      confirmText: t('closeDialog.confirm'),
      destructive: true,
    });
    if (!ok) return;
    setBusy('close');
    try {
      await api.careers.closePosting(posting.id);
      toast.success(t('closed'));
      onChanged();
      onClose();
    } catch (err) {
      toast.error(errorText(err, tErrors, { fallback: t('closeFailed') }));
    } finally {
      setBusy(null);
    }
  }

  async function onReopen() {
    if (!posting) return;
    const ok = await confirmDialog({
      title: t('reopenDialog.title'),
      description: t('reopenDialog.description'),
      confirmText: t('reopenDialog.confirm'),
    });
    if (!ok) return;
    setBusy('reopen');
    try {
      await api.careers.reopenPosting(posting.id);
      toast.success(t('reopened'));
      onChanged();
      onClose();
    } catch (err) {
      toast.error(errorText(err, tErrors, { fallback: t('reopenFailed') }));
    } finally {
      setBusy(null);
    }
  }

  async function onDelete() {
    if (!posting) return;
    const ok = await confirmDialog({
      title: t('deleteDialog.title'),
      description: t('deleteDialog.description', { title: posting.title }),
      confirmText: t('deleteDialog.confirm'),
      destructive: true,
    });
    if (!ok) return;
    setBusy('delete');
    try {
      await api.careers.deletePosting(posting.id);
      toast.success(t('deleted'));
      onChanged();
      onClose();
    } catch (err) {
      toast.error(errorText(err, tErrors, { fallback: t('deleteFailed') }));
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

  const textArea = (key: keyof Form, label: string, rows: number) => (
    <Field id={`posting-${key}`} label={label} error={errors[key]} hint={t('markdownHint')}>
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
            <DialogTitle>{isNew ? t('newTitle') : posting ? posting.title : t('untitled')}</DialogTitle>
            {status && <PostingStatusBadge status={status} />}
          </div>
          <DialogDescription id="posting-editor-desc">
            {isNew
              ? t('stateNew')
              : status === 'PUBLISHED'
                ? t('statePublished')
                : status === 'CLOSED'
                  ? t('stateClosed')
                  : t('stateDraft')}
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
                {t('fixFields', { fields: Object.keys(errors).join(', ') })}
              </div>
            )}
            <div className="grid gap-4 sm:grid-cols-2">
              <Field id="posting-title" label={t('fields.title')} error={errors.title}>
                <Input id="posting-title" value={form.title} maxLength={160} onChange={(e) => set('title', e.target.value)} aria-invalid={!!errors.title} />
              </Field>
              <Field
                id="posting-slug"
                label={t('fields.slug')}
                error={errors.slug}
                hint={slugEditable ? t('fields.slugHintEditable') : t('fields.slugHintFixed')}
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
              <Field id="posting-team" label={t('fields.team')} error={errors.team}>
                <Input id="posting-team" value={form.team} maxLength={80} onChange={(e) => set('team', e.target.value)} aria-invalid={!!errors.team} />
              </Field>
              <Field id="posting-location" label={t('fields.location')} error={errors.location} hint={t('fields.locationHint')}>
                <Input id="posting-location" value={form.location} maxLength={160} onChange={(e) => set('location', e.target.value)} aria-invalid={!!errors.location} />
              </Field>
              <Field id="posting-workMode" label={t('fields.workMode')} error={errors.workMode}>
                <Select value={form.workMode || 'none'} onValueChange={(v) => set('workMode', v === 'none' ? '' : (v as JobWorkMode))}>
                  <SelectTrigger id="posting-workMode">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">{t('fields.notSet')}</SelectItem>
                    {WORK_MODES.map((m) => (
                      <SelectItem key={m} value={m}>
                        {text.workMode(m)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <Field id="posting-employmentType" label={t('fields.employmentType')}>
                <Select value={form.employmentType} onValueChange={(v) => set('employmentType', v as JobEmploymentType)}>
                  <SelectTrigger id="posting-employmentType">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {EMPLOYMENT_TYPES.map((m) => (
                      <SelectItem key={m} value={m}>
                        {text.employmentType(m)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <Field id="posting-compensation" label={t('fields.compensation')} error={errors.compensation} hint={t('fields.compensationHint')}>
                <Input id="posting-compensation" value={form.compensation} maxLength={200} onChange={(e) => set('compensation', e.target.value)} />
              </Field>
              <Field id="posting-closesAt" label={t('fields.closesAt')} error={errors.closesAt} hint={t('fields.closesAtHint')}>
                <DateInput id="posting-closesAt" value={form.closesAt} onChange={(v) => set('closesAt', v)} />
              </Field>
            </div>

            <Field
              id="posting-summary"
              label={t('fields.summary')}
              error={errors.summary}
              hint={t('fields.summaryHint', { count: form.summary.length })}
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
            {textArea('about', t('fields.about'), 5)}
            {textArea('responsibilities', t('fields.responsibilities'), 5)}
            {textArea('requirements', t('fields.requirements'), 5)}
            {textArea('niceToHave', t('fields.niceToHave'), 3)}
            {textArea('offer', t('fields.offer'), 3)}

            <div className="max-w-40">
              <Field id="posting-sortOrder" label={t('fields.sortOrder')} hint={t('fields.sortOrderHint')}>
                <Input id="posting-sortOrder" type="number" inputMode="numeric" value={form.sortOrder} onChange={(e) => set('sortOrder', e.target.value)} />
              </Field>
            </div>

            {needsList.length > 0 && status !== 'PUBLISHED' && status !== 'CLOSED' && (
              <p className="text-xs text-muted-foreground">
                {text.publishHint(needsList)}
              </p>
            )}

            <div className="sticky -bottom-6 -mx-6 -mb-6 flex flex-wrap items-center gap-2 border-t bg-popover px-6 py-4">
              {posting && (
                <Button variant="destructive-outline" size="sm" loading={busy === 'delete'} disabled={!!busy && busy !== 'delete'} onClick={() => void onDelete()}>
                  <Trash2 aria-hidden />
                  {t('delete')}
                </Button>
              )}
              <div className="ml-auto flex flex-wrap items-center gap-2">
                {status === 'PUBLISHED' && (
                  <Button variant="outline" loading={busy === 'close'} disabled={!!busy && busy !== 'close'} onClick={() => void onClosePosting()}>
                    {t('closePosting')}
                  </Button>
                )}
                {status === 'CLOSED' && (
                  <Button variant="outline" loading={busy === 'reopen'} disabled={!!busy && busy !== 'reopen'} onClick={() => void onReopen()}>
                    {t('reopen')}
                  </Button>
                )}
                <Button variant="secondary" loading={busy === 'save'} disabled={!ready || (!!busy && busy !== 'save')} onClick={() => void onSave()}>
                  {isNew ? t('createDraft') : t('save')}
                </Button>
                {(isNew || status === 'DRAFT') && (
                  <Button loading={busy === 'publish'} disabled={!ready || (!!busy && busy !== 'publish')} onClick={() => void onPublish()}>
                    {t('publish')}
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
