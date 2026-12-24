// Mirrors the limits of POST /feedback/attachments (storage.service uploadFeedbackAttachment).
export const MAX_FEEDBACK_FILES = 5;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_VIDEO_BYTES = 20 * 1024 * 1024;

/** Why a file cannot be attached: a message of `feedbackComposer.file`, and its argument. */
export interface FeedbackFileProblem {
  key: 'notMedia' | 'imageTooLarge' | 'videoTooLarge';
  name: string;
}

/** Returns why the file cannot be attached, or null when it can. */
export function feedbackFileProblem({ name, type, size }: Pick<File, 'name' | 'type' | 'size'>): FeedbackFileProblem | null {
  const isImage = type.startsWith('image/');
  const isVideo = type.startsWith('video/');
  if (!isImage && !isVideo) return { key: 'notMedia', name };
  if (isImage && size > MAX_IMAGE_BYTES) return { key: 'imageTooLarge', name };
  if (isVideo && size > MAX_VIDEO_BYTES) return { key: 'videoTooLarge', name };
  return null;
}

export type FeedbackAttachmentRef = { url: string; mimeType: string; kind: 'image' | 'video' };

/** One file could not be uploaded. `cause` is what the request answered; the screen writes the sentence. */
export class FeedbackUploadError extends Error {
  constructor(
    readonly fileName: string,
    cause: unknown,
  ) {
    super(`${fileName}: ${(cause as Error | undefined)?.message || 'upload failed'}`, { cause });
    this.name = 'FeedbackUploadError';
  }
}

const uploaded = new WeakMap<File, FeedbackAttachmentRef>();

/** Uploads each file once: a retry after a failed submit reuses the files already stored. */
export async function uploadFeedbackFiles(
  files: File[],
  upload: (file: File) => Promise<FeedbackAttachmentRef>,
  onProgress?: (done: number, total: number) => void,
): Promise<FeedbackAttachmentRef[]> {
  const out: FeedbackAttachmentRef[] = [];
  for (const f of files) {
    onProgress?.(out.length, files.length);
    let ref = uploaded.get(f);
    if (!ref) {
      try {
        ref = await upload(f);
      } catch (err) {
        throw new FeedbackUploadError(f.name, err);
      }
      uploaded.set(f, ref);
    }
    out.push(ref);
  }
  return out;
}

/** The screen picker never answered within the time limit. */
export const CAPTURE_TIMEOUT_MS = 60_000;

export class CaptureTimeoutError extends Error {
  constructor() {
    super('The screen picker did not answer');
    this.name = 'CaptureTimeoutError';
  }
}

export class CaptureCancelledError extends Error {
  constructor() {
    super('Screen capture cancelled');
    this.name = 'CaptureCancelledError';
  }
}

/**
 * Runs `start` (getDisplayMedia) but gives up after `timeoutMs` or when `signal` aborts, so the
 * button never sticks on "Capturing...". A stream that arrives after giving up is handed to
 * `discardLate` (stop its tracks) so no capture keeps running unseen.
 */
export function startWithTimeoutAndCancel<T>(
  start: () => Promise<T>,
  opts: { timeoutMs: number; signal?: AbortSignal; discardLate?: (value: T) => void },
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return false;
      settled = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      fn();
      return true;
    };
    const onAbort = () => finish(() => reject(new CaptureCancelledError()));
    const timer = setTimeout(() => finish(() => reject(new CaptureTimeoutError())), opts.timeoutMs);
    if (opts.signal?.aborted) {
      onAbort();
    } else {
      opts.signal?.addEventListener('abort', onAbort, { once: true });
    }
    start().then(
      (value) => {
        if (!finish(() => resolve(value))) opts.discardLate?.(value);
      },
      (err) => void finish(() => reject(err)),
    );
  });
}
