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
export const STILL_WORKING_MESSAGE =
  'This takes longer than the connection allows. The server may still be working on it: check the result before you start it again.';

/**
 * The message for an error response whose body is not JSON. An ingress or proxy answers an outage with
 * an HTML page (or a bare "upstream connect error"), which must never become toast text.
 */
export function nonJsonErrorMessage(status: number, body: string, contentType?: string | null): string {
  const text = body.trim();
  // A gateway stopped waiting (524 is Cloudflare's, after about 100 seconds): the work itself may go on.
  if (status === 504 || status === 524) return STILL_WORKING_MESSAGE;
  if (status >= 500 || /html/i.test(contentType ?? '') || /^</.test(text)) return SERVICE_UNAVAILABLE_MESSAGE;
  return text.slice(0, 200);
}
