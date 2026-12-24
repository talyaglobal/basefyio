'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { feedbackErrorText } from '@/lib/feedback-error-text';
import { formatBytes } from '@/lib/format';
import {
  CAPTURE_TIMEOUT_MS,
  MAX_FEEDBACK_FILES,
  feedbackFileProblem,
  startWithTimeoutAndCancel,
  uploadFeedbackFiles,
} from '@/lib/feedback-media';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { AlertTriangle, ArrowLeft, Lightbulb, Loader2, Paperclip, X, Camera } from 'lucide-react';
import { appVersionLabel, fetchLatestChangelog } from '@/lib/latest-changelog';

type ModalStep = 'choose' | 'issue' | 'idea';

interface FeedbackModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const MAX_FILES = MAX_FEEDBACK_FILES;
const ACCEPT = 'image/jpeg,image/png,image/webp,image/gif,video/mp4,video/webm,video/quicktime';

export function FeedbackModal({ open, onOpenChange }: FeedbackModalProps) {
  const t = useTranslations('feedbackComposer');
  const tFile = useTranslations('feedbackComposer.file');
  const tErrors = useTranslations('errors');
  const [step, setStep] = useState<ModalStep>('choose');
  const [description, setDescription] = useState('');
  const [loading, setLoading] = useState(false);
  const [uploadStatus, setUploadStatus] = useState('');
  const [takingScreenshot, setTakingScreenshot] = useState(false);
  const captureAbortRef = useRef<AbortController | null>(null);
  useEffect(() => () => captureAbortRef.current?.abort(), []);
  const [files, setFiles] = useState<File[]>([]);
  const [previewIndex, setPreviewIndex] = useState<number | null>(null);
  const [appVersion, setAppVersion] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [pageUrl, setPageUrl] = useState('');
  const currentUrl = typeof window !== 'undefined' ? window.location.href : '';

  // Closing (Esc, outside click, Cancel) must not silently drop a typed draft.
  async function requestOpenChange(next: boolean) {
    if (!next && description.trim() && !loading && !(await confirmDialog({
      title: t('discard.title'),
      description: t('discard.description'),
      confirmText: t('discard.confirm'),
      destructive: true,
    }))) return;
    onOpenChange(next);
  }

  useEffect(() => {
    fetchLatestChangelog()
      .then((d) => { const v = appVersionLabel(d); if (v) setAppVersion(v); })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (open) setPageUrl(window.location.href);
    if (!open) {
      setStep('choose');
      setFiles([]);
      setPreviewIndex(null);
      setDescription('');
    }
  }, [open]);

  const previewFile = previewIndex !== null ? files[previewIndex] : null;
  const previewUrl = useMemo(() => {
    if (!previewFile) return null;
    return URL.createObjectURL(previewFile);
  }, [previewFile]);

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  function addFilesFromList(list: ArrayLike<File> | null) {
    if (!list?.length) return;
    const next = [...files];
    let skippedForLimit = false;
    for (const f of Array.from(list)) {
      const problem = feedbackFileProblem(f);
      if (problem) {
        toast.error(tFile(problem.key, { name: problem.name }));
        continue;
      }
      if (next.length >= MAX_FILES) {
        skippedForLimit = true;
        continue;
      }
      next.push(f);
    }
    if (skippedForLimit) toast.message(tFile('skipped', { max: MAX_FILES }));
    setFiles(next);
  }

  function addFilesFromArray(items: File[]) {
    if (!items.length) return false;
    const before = files.length;
    addFilesFromList(items);
    const added = Math.min(items.filter((f) => !feedbackFileProblem(f)).length, MAX_FILES - before);
    if (added > 0) {
      toast.success(tFile('pasted', { count: added }));
      return true;
    }
    return false;
  }

  function handlePaste(e: React.ClipboardEvent) {
    const clipboardItems = Array.from(e.clipboardData?.items || []);
    if (!clipboardItems.length) return;
    const pastedFiles = clipboardItems
      .filter((item) => item.kind === 'file')
      .map((item) => item.getAsFile())
      .filter((f): f is File => !!f);
    if (!pastedFiles.length) return;
    const added = addFilesFromArray(pastedFiles);
    if (added) e.preventDefault();
  }

  function removeFile(index: number) {
    setFiles((prev) => prev.filter((_, i) => i !== index));
  }

  async function takeScreenshot() {
    if (files.length >= MAX_FILES) {
      toast.error(tFile('limit', { max: MAX_FILES }));
      return;
    }
    setTakingScreenshot(true);
    const controller = new AbortController();
    captureAbortRef.current = controller;
    try {
      // Use the native Screen Capture API for a real pixel-perfect screenshot. The picker may never
      // answer (blocked prompt, embedded browser), so it is bounded by a time limit and a Cancel button.
      const stream = await startWithTimeoutAndCancel(
        () =>
          navigator.mediaDevices.getDisplayMedia({
            video: { displaySurface: 'browser' } as any,
            audio: false,
            preferCurrentTab: true,
          } as any),
        {
          timeoutMs: CAPTURE_TIMEOUT_MS,
          signal: controller.signal,
          discardLate: (late) => late.getTracks().forEach((track) => track.stop()),
        },
      );
      const track = stream.getVideoTracks()[0];
      // Wait a frame so the capture is stable
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const imageCapture = new (window as any).ImageCapture(track);
      const bitmap = await imageCapture.grabFrame();
      track.stop();

      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const ctx = canvas.getContext('2d')!;
      ctx.drawImage(bitmap, 0, 0);
      bitmap.close();

      const blob = await new Promise<Blob>((resolve) => {
        canvas.toBlob((b) => resolve(b!), 'image/png', 0.95);
      });
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, -5);
      const file = new File([blob], `screenshot-${timestamp}.png`, { type: 'image/png' });
      const problem = feedbackFileProblem(file);
      if (problem) {
        toast.error(tFile(problem.key, { name: problem.name }));
      } else {
        setFiles((prev) => [...prev, file]);
        toast.success(t('screenshot.captured'));
      }
    } catch (err: any) {
      // Cancelled, timed out, blocked, or the API is not available
      if (err?.name === 'CaptureCancelledError') {
        // The user pressed Cancel: nothing to report.
      } else if (err?.name === 'CaptureTimeoutError') {
        toast.error(t('screenshot.timedOut'));
      } else if (err?.name === 'NotAllowedError') {
        toast.error(t('screenshot.blocked'));
      } else if (err?.name === 'NotFoundError' || err?.name === 'AbortError') {
        toast.error(t('screenshot.noScreen'));
      } else {
        toast.error(t('screenshot.failed'));
      }
    } finally {
      captureAbortRef.current = null;
      setTakingScreenshot(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!description.trim()) return;

    setLoading(true);
    try {
      const attachments = await uploadFeedbackFiles(files, api.feedback.uploadAttachment, (done, total) =>
        setUploadStatus(t('uploading', { current: done + 1, total })),
      );

      const feedbackType = step === 'idea' ? 'FEATURE' : 'BUG';
      const titleLine = description.trim().split('\n')[0].slice(0, 120);

      await api.feedback.create({
        url: pageUrl.trim() || currentUrl,
        title: titleLine,
        description: description.trim(),
        type: feedbackType,
        attachments: attachments.length ? attachments : undefined,
        appVersion: appVersion || undefined,
      });
      toast.success(t(step === 'idea' ? 'idea.sent' : 'issue.sent'));
      onOpenChange(false);
    } catch (err) {
      toast.error(feedbackErrorText(err, tFile, tErrors, t('failed')));
    } finally {
      setLoading(false);
      setUploadStatus('');
    }
  }

  const kind = step === 'issue' ? 'issue' : 'idea';

  // ── Shared form for both Issue and Idea ──
  function renderForm() {
    return (
      <DialogContent className="sm:max-w-2xl max-h-[min(90dvh,720px)] flex flex-col overflow-hidden">
        <DialogHeader>
          <div className="flex items-center gap-2">
            <button onClick={() => setStep('choose')} aria-label={t('back')} className="rounded p-1 hover:bg-accent">
              <ArrowLeft className="h-4 w-4" />
            </button>
            <DialogTitle>{t(`${kind}.title`)}</DialogTitle>
          </div>
          <DialogDescription>{t(`${kind}.description`, { max: MAX_FILES })}</DialogDescription>
        </DialogHeader>

        <form
          onSubmit={handleSubmit}
          onPaste={handlePaste}
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
        >
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto pr-1">
            <div className="space-y-2 shrink-0">
              <Label className="text-xs text-muted-foreground">{t('page')}</Label>
              <Input value={pageUrl} onChange={(e) => setPageUrl(e.target.value)} maxLength={2000} className="text-xs" />
            </div>

            <div className="space-y-2 shrink-0">
              <Label htmlFor="fb-desc">
                {t.rich('description', { required: (star) => <span className="text-destructive">{star}</span> })}
              </Label>
              <Textarea
                id="fb-desc"
                placeholder={t(`${kind}.placeholder`)}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                rows={5}
                className="resize-y min-h-[120px]"
                required
                autoFocus
              />
            </div>

            <div className="space-y-2 shrink-0">
              <Label>{t('attachments')}</Label>
              <input
                ref={fileInputRef}
                type="file"
                accept={ACCEPT}
                multiple
                className="hidden"
                onChange={(e) => {
                  addFilesFromList(e.target.files);
                  e.target.value = '';
                }}
              />
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-8"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={loading || files.length >= MAX_FILES || takingScreenshot}
                >
                  <Paperclip className="mr-1.5 h-3.5 w-3.5" />
                  {t('addFile')}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-8"
                  onClick={takeScreenshot}
                  disabled={loading || files.length >= MAX_FILES || takingScreenshot}
                >
                  {takingScreenshot ? (
                    <><Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />{t('capturing')}</>
                  ) : (
                    <><Camera className="mr-1.5 h-3.5 w-3.5" />{t('takeScreenshot')}</>
                  )}
                </Button>
                {takingScreenshot && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-8"
                    onClick={() => captureAbortRef.current?.abort()}
                  >
                    {t('cancel')}
                  </Button>
                )}
                <span className="text-xs text-muted-foreground">{files.length}/{MAX_FILES}</span>
                <span className="text-xs text-muted-foreground">{t('pasteTip')}</span>
              </div>
              {files.length > 0 && (
                <ul className="flex flex-col gap-2 max-h-[140px] overflow-y-auto rounded-md border p-2">
                  {files.map((f, i) => (
                    <li key={`${f.name}-${i}`} className="flex items-center gap-2 rounded bg-muted/50 px-2 py-1.5 text-xs">
                      <button
                        type="button"
                        onClick={() => setPreviewIndex(i)}
                        className="min-w-0 flex-1 truncate text-left font-medium underline-offset-2 hover:underline"
                      >
                        {f.name}
                      </button>
                      <span className="shrink-0 text-muted-foreground">{formatBytes(f.size)}</span>
                      <button
                        type="button"
                        onClick={() => removeFile(i)}
                        aria-label={t('removeFile', { name: f.name })}
                        className="shrink-0 rounded p-0.5 hover:bg-destructive/10 text-muted-foreground hover:text-destructive"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          <DialogFooter className="shrink-0 border-t pt-3 mt-3 gap-2 sm:gap-0">
            <Button type="button" variant="outline" onClick={() => requestOpenChange(false)} disabled={loading}>
              {t('cancel')}
            </Button>
            <Button type="submit" disabled={loading || !description.trim()}>
              {loading ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" />{uploadStatus || t('sending')}</> : t(`${kind}.submit`)}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    );
  }

  return (
    <Dialog open={open} onOpenChange={requestOpenChange}>
      {step === 'choose' && (
        <DialogContent aria-describedby={undefined} className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{t('choose.title')}</DialogTitle>
          </DialogHeader>
          <div className="grid grid-cols-2 gap-3 py-2">
            <button
              onClick={() => setStep('issue')}
              className="flex flex-col items-center gap-2 rounded-md border p-6 transition-colors hover:bg-accent hover:border-primary/30"
            >
              <AlertTriangle className="h-8 w-8 text-warning-text" />
              <span className="text-sm font-semibold">{t('choose.issue')}</span>
              <span className="text-xs text-muted-foreground">{t('choose.issueHint')}</span>
            </button>
            <button
              onClick={() => setStep('idea')}
              className="flex flex-col items-center gap-2 rounded-md border p-6 transition-colors hover:bg-accent hover:border-primary/30"
            >
              <Lightbulb className="h-8 w-8 text-warning-text" />
              <span className="text-sm font-semibold">{t('choose.idea')}</span>
              <span className="text-xs text-muted-foreground">{t('choose.ideaHint')}</span>
            </button>
          </div>
        </DialogContent>
      )}

      {(step === 'issue' || step === 'idea') && renderForm()}

      {/* Attachment preview */}
      <Dialog open={previewIndex !== null} onOpenChange={(next) => { if (!next) setPreviewIndex(null); }}>
        <DialogContent aria-describedby={undefined} className="sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle className="truncate">{previewFile?.name || t('preview.title')}</DialogTitle>
          </DialogHeader>
          <div className="max-h-[70vh] overflow-auto rounded-md border bg-black/5 p-2">
            {previewFile && previewUrl && previewFile.type.startsWith('image/') ? (
              <img src={previewUrl} alt={previewFile.name} className="mx-auto h-auto max-h-[66vh] w-auto rounded" />
            ) : previewFile && previewUrl && previewFile.type.startsWith('video/') ? (
              <video src={previewUrl} controls className="mx-auto h-auto max-h-[66vh] w-full rounded bg-black" />
            ) : (
              <p className="text-sm text-muted-foreground">{t('preview.unavailable')}</p>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </Dialog>
  );
}
