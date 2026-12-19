/**
 * Response headers a browser page may read on a cross-origin answer (Access-Control-Expose-Headers).
 * Anything not listed here is hidden from `fetch` even when the server sends it.
 */
export const CORS_EXPOSED_HEADERS: readonly string[] = [
  'Content-Range',
  'X-Total-Count',
  'X-Max-Rows',
  'Link',
  'Preference-Applied',
  'Location',
  'X-Supabase-Api-Version',
  // which REST dialect answered (#327)
  'X-Basefyio-Dialect',
  'Upload-Offset',
  'Upload-Length',
  'Tus-Resumable',
  // storage-js downloads: size, cache validation, file name, partial content
  'Content-Length',
  'ETag',
  'Content-Disposition',
  'Accept-Ranges',
  // Functions: relay errors are told apart from a function's own answer by these
  'x-relay-error',
  'x-bf-relay-error',
  'sb-error-code',
  'x-bf-invocation-id',
  // 429 / 503 answers (sign-in lockout, rate limits, overload): when to try again (#543 AUTH-07)
  'Retry-After',
  'RateLimit-Limit',
  'RateLimit-Remaining',
  'RateLimit-Reset',
];
