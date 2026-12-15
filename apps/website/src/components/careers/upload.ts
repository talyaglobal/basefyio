/** The outcome of one POST of the application: a response (any status) or a failure to get one. */
export type UploadOutcome =
  | { kind: "response"; status: number; body: Record<string, unknown> | null }
  | { kind: "network" }
  | { kind: "timeout" };

/**
 * POSTs multipart form data with XMLHttpRequest, because fetch cannot report upload progress.
 * `onProgress` gets 0 to 100 while the request body is sent. No credentials, no custom headers:
 * the browser sets the multipart boundary itself.
 */
export function postForm(url: string, data: FormData, onProgress: (percent: number) => void): Promise<UploadOutcome> {
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url);
    xhr.timeout = 5 * 60 * 1000;
    xhr.responseType = "text";
    xhr.setRequestHeader("Accept", "application/json");
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) onProgress(Math.min(100, Math.round((event.loaded / event.total) * 100)));
    };
    xhr.onload = () => {
      let body: Record<string, unknown> | null = null;
      try {
        const parsed: unknown = JSON.parse(xhr.responseText);
        body = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
      } catch {
        body = null;
      }
      // Retry-After is not read: the browser hides it from cross-origin pages unless the API exposes it,
      // and the 429 body carries the same number as details.retryAfterSeconds.
      resolve({ kind: "response", status: xhr.status, body });
    };
    xhr.onerror = () => resolve({ kind: "network" });
    xhr.onabort = () => resolve({ kind: "network" });
    xhr.ontimeout = () => resolve({ kind: "timeout" });
    xhr.send(data);
  });
}
