import { NETWORK_ERROR_MESSAGE, SERVICE_UNAVAILABLE_MESSAGE } from '@/lib/network-error';
import type { AppMessages } from '@/lib/i18n/messages';
import type { Translator } from '@/lib/i18n/translator';

type ErrorKey = keyof AppMessages['errors'];

/**
 * Sentences the request layer itself writes (lib/api.ts, lib/network-error.ts). It gives them no
 * `code`, so they are recognized by their text; a test compares this list with those files.
 */
export const REQUEST_LAYER_MESSAGES: Readonly<Record<string, ErrorKey>> = {
  [NETWORK_ERROR_MESSAGE]: 'NETWORK_ERROR',
  [SERVICE_UNAVAILABLE_MESSAGE]: 'SERVICE_UNAVAILABLE',
  'Request timed out — the server may be restarting. Try again shortly.': 'REQUEST_TIMED_OUT',
  'Session expired': 'SESSION_EXPIRED',
  'Connection issue while refreshing session. Please retry.': 'SESSION_REFRESH_FAILED',
};

type Values = Record<string, string | number>;

function keyOf(message: string, code: unknown, status: unknown): string | undefined {
  if (Object.prototype.hasOwnProperty.call(REQUEST_LAYER_MESSAGES, message)) return REQUEST_LAYER_MESSAGES[message];
  if (message === `Request failed: ${status}`) return 'REQUEST_FAILED';
  // Without a code of its own the request layer copies the sentence into `code`: not a key.
  return typeof code === 'string' && /^\w+$/.test(code) ? code : undefined;
}

/**
 * The text to show for a failed request. An error whose `code` has a message in the `errors` catalog
 * shows that message; every other one shows what the server wrote, in English; an error without any
 * text shows `fallback`.
 *
 * `t` is `useTranslations('errors')`. The numbers and strings of the server's `details` are arguments
 * of the message, and `values` adds what only the page knows (`{ form: 'signup' }`).
 */
export function errorText(
  err: unknown,
  t: Translator<'errors'>,
  { fallback = '', values }: { fallback?: string; values?: Values } = {},
): string {
  const { message, code, status, details } = (err ?? {}) as Record<'message' | 'code' | 'status' | 'details', unknown>;
  const serverText = typeof message === 'string' ? message : '';
  const key = keyOf(serverText, code, status);
  if (key && t.has(key as ErrorKey)) {
    const args: Values = { ...(typeof status === 'number' ? { status } : {}) };
    for (const [name, value] of Object.entries(details && typeof details === 'object' ? details : {})) {
      if (typeof value === 'string' || typeof value === 'number') args[name] = value;
    }
    // The key is only known at run time, so its arguments cannot be typed.
    const text = (t as unknown as (key: string, values: Values) => string)(key, { ...args, ...values });
    // A message whose argument is missing cannot be written: next-intl answers with the fallback text.
    if (text && text !== `errors.${key}`) return text;
  }
  return serverText || fallback;
}
