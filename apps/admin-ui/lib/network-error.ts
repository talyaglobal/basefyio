/** Browser fetch() failures are bare TypeErrors with engine-specific text. */
const NETWORK_MESSAGES = /^(failed to fetch|load failed|networkerror when attempting to fetch resource\.?|network request failed)$/i;

export const NETWORK_ERROR_MESSAGE = "Can't reach the server. Check your connection and try again.";

export function isNetworkError(err: unknown): boolean {
  return err instanceof TypeError && NETWORK_MESSAGES.test(err.message.trim());
}

/** Turns "Failed to fetch" into a sentence a person can act on; other errors pass through. */
export function friendlyError(err: unknown, fallback = 'Something went wrong'): string {
  if (isNetworkError(err)) return NETWORK_ERROR_MESSAGE;
  if (err instanceof Error && err.message) return err.message;
  return fallback;
}

export const SERVICE_UNAVAILABLE_MESSAGE = 'The service is temporarily unavailable. Please try again in a moment.';

/**
 * The message for an error response whose body is not JSON. An ingress or proxy answers an outage with
 * an HTML page (or a bare "upstream connect error"), which must never become toast text.
 */
export function nonJsonErrorMessage(status: number, body: string, contentType?: string | null): string {
  const text = body.trim();
  if (status >= 500 || /html/i.test(contentType ?? '') || /^</.test(text)) return SERVICE_UNAVAILABLE_MESSAGE;
  return text.slice(0, 200);
}
