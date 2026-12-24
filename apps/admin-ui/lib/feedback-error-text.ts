import { FeedbackUploadError } from '@/lib/feedback-media';
import { errorText } from '@/lib/i18n/error-text';
import type { Translator } from '@/lib/i18n/translator';

/** What to show when feedback or a comment could not be sent; names the file when an upload was refused. */
export function feedbackErrorText(
  err: unknown,
  t: Translator<'feedbackComposer.file'>,
  tErrors: Translator<'errors'>,
  fallback: string,
): string {
  if (!(err instanceof FeedbackUploadError)) return errorText(err, tErrors, { fallback });
  const reason = errorText(err.cause, tErrors);
  return reason ? t('uploadFailed', { name: err.fileName, reason }) : t('uploadFailedUnknown', { name: err.fileName });
}
