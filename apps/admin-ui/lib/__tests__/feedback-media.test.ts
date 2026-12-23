import { createTranslator } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';
import errors from '../../messages/en/errors.json';
import feedbackComposer from '../../messages/en/feedbackComposer.json';
import { feedbackErrorText } from '@/lib/feedback-error-text';
import { FeedbackUploadError, feedbackFileProblem, uploadFeedbackFiles } from '@/lib/feedback-media';
import { NETWORK_ERROR_MESSAGE } from '@/lib/network-error';

const MB = 1024 * 1024;
const t = createTranslator({ locale: 'en', messages: { feedbackComposer }, namespace: 'feedbackComposer.file' });
const tErrors = createTranslator({ locale: 'en', messages: { errors }, namespace: 'errors' });

describe('feedbackFileProblem', () => {
  const problem = (type: string, size: number) => {
    const p = feedbackFileProblem({ name: 'a.bin', type, size });
    return p && t(p.key, { name: p.name });
  };

  it('names the file and what is wrong with it', () => {
    expect(problem('application/pdf', 1)).toBe('a.bin: only images or videos');
    expect(problem('image/png', 5 * MB + 1)).toBe('a.bin: images can be at most 5 MB');
    expect(problem('video/mp4', 20 * MB + 1)).toBe('a.bin: videos can be at most 20 MB');
  });

  it('accepts a file at the limit', () => {
    expect(problem('image/png', 5 * MB)).toBeNull();
    expect(problem('video/mp4', 20 * MB)).toBeNull();
  });
});

describe('a refused upload', () => {
  const file = new File(['x'], 'shot.png', { type: 'image/png' });
  const refused = (cause: unknown) =>
    uploadFeedbackFiles([file], vi.fn().mockRejectedValue(cause)).then(
      () => { throw new Error('not refused'); },
      (err: unknown) => err,
    );

  it('names the file and the reason', async () => {
    const err = await refused(new Error('File is infected'));
    expect(err).toBeInstanceOf(FeedbackUploadError);
    expect((err as Error).message).toBe('shot.png: File is infected');
    expect(feedbackErrorText(err, t, tErrors, 'Failed')).toBe('shot.png: File is infected');
    expect(feedbackErrorText(await refused(undefined), t, tErrors, 'Failed')).toBe('shot.png: upload failed');
  });

  it('says other errors as they are, and the fallback for one without a text', () => {
    expect(feedbackErrorText(new Error(NETWORK_ERROR_MESSAGE), t, tErrors, 'Failed')).toBe(NETWORK_ERROR_MESSAGE);
    expect(feedbackErrorText({}, t, tErrors, 'Failed')).toBe('Failed');
  });
});
