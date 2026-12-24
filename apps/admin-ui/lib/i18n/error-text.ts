import { NETWORK_ERROR_MESSAGE, SERVICE_UNAVAILABLE_MESSAGE } from '@/lib/network-error';
import type { AppMessages } from '@/lib/i18n/messages';
import { serverErrorText } from '@/lib/i18n/server-errors';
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

const plainValues = (from: unknown): Values =>
  Object.fromEntries(
    Object.entries(from && typeof from === 'object' ? from : {}).filter(
      (e): e is [string, string | number] => typeof e[1] === 'string' || typeof e[1] === 'number',
    ),
  );

function say(key: string, t: Translator<'errors'>, values: Values): string | undefined {
  // The catalog of the API's codes comes with the first refused request; `errors` is part of every page.
  if (!t.has(key as ErrorKey)) return serverErrorText(key, values);
  // The key is only known at run time, so its arguments cannot be typed.
  const text = (t as unknown as (key: string, values: Values) => string)(key, values);
  // A message whose argument is missing cannot be written: next-intl answers with the fallback text.
  return text && text !== `errors.${key}` ? text : undefined;
}

/** The broken rules of a refused form (`details.fields` of the request validation), or undefined when one has no text. */
function fieldsText(details: unknown, t: Translator<'errors'>): string | undefined {
  const fields = (details as { fields?: unknown } | null | undefined)?.fields;
  if (!Array.isArray(fields) || !fields.length) return undefined;
  const texts = fields.map((f: { field?: unknown; code?: unknown; params?: unknown } | null) =>
    typeof f?.code === 'string' ? say(f.code, t, { ...plainValues(f.params), field: String(f.field ?? '') }) : undefined,
  );
  return texts.every(Boolean) ? [...new Set(texts)].join('; ') : undefined;
}

/** A list of ids in the details (`changed: ['name', 'tags']`) in words: the message `<CODE>_ITEM` names one `{item}`. */
function listValues(key: string, details: unknown, t: Translator<'errors'>): Values {
  const lists = Object.entries(details && typeof details === 'object' ? details : {}).filter(
    (e): e is [string, string[]] => Array.isArray(e[1]) && e[1].length > 0 && e[1].every((id) => typeof id === 'string'),
  );
  return Object.fromEntries(
    lists.flatMap(([name, ids]) => {
      const words = ids.map((item) => say(`${key}_ITEM`, t, { item }));
      return words.every(Boolean) ? [[name, words.join(', ')]] : [];
    }),
  );
}

/**
 * The text to show for a failed request. An error whose `code` has a message in the `errors` or the
 * `serverErrors` catalog shows that message, a refused form the sentences of its broken rules; every other
 * one shows what the server wrote, in English; an error without any text shows `fallback`.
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
  // A message that quotes the broken rules ("Validation failed: {reason}") quotes them in its own language.
  const rules = fieldsText(details, t);
  const args = {
    ...(typeof status === 'number' ? { status } : {}),
    ...plainValues(details),
    ...(key ? listValues(key, details, t) : {}),
    ...(rules ? { reason: rules } : {}),
    ...values,
  };
  return (key && say(key, t, args)) || rules || serverText || fallback;
}
