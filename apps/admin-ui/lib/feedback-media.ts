// Mirrors the limits of POST /feedback/attachments (storage.service uploadFeedbackAttachment).
export const MAX_FEEDBACK_FILES = 5;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_VIDEO_BYTES = 20 * 1024 * 1024;

/** Returns why the file cannot be attached, or null when it can. */
export function feedbackFileProblem(file: File): string | null {
  const isImage = file.type.startsWith('image/');
  const isVideo = file.type.startsWith('video/');
  if (!isImage && !isVideo) return `${file.name}: only images or videos`;
  if (isImage && file.size > MAX_IMAGE_BYTES) return `${file.name}: images can be at most 5 MB`;
  if (isVideo && file.size > MAX_VIDEO_BYTES) return `${file.name}: videos can be at most 20 MB`;
  return null;
}

export type FeedbackAttachmentRef = { url: string; mimeType: string; kind: 'image' | 'video' };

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
      } catch (err: any) {
        throw new Error(`${f.name}: ${err?.message || 'upload failed'}`);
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
