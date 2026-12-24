/**
 * An English error text plus what a page needs to say it in the reader's language: a stable `code` and, in
 * `details`, the variable parts of the sentence as plain values. For the argument of a Nest exception:
 *
 *   throw new NotFoundException(coded('TABLE_NOT_FOUND', `Table "${table}" not found`, { table }));
 *
 * One code has one English text, and the dashboard's catalogs hold the same text with the same argument
 * names; scripts/api-error-lint.mjs compares them. Convention: docs/ops/i18n-guards.md, "Error codes".
 */
export interface CodedError {
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

const added = new WeakSet<object>();

export function coded(code: string, message: string, details?: Record<string, unknown>): CodedError {
  const body: CodedError = { code, message, ...(details ? { details } : {}) };
  added.add(body);
  return body;
}

/** `coded()` for an exception whose body has fields of its own (`{ statusCode, resource, … }`). */
export function codedBody<T extends object>(error: string | CodedError, extra: T): T & { message: string } {
  const body = { ...extra, ...(typeof error === 'string' ? { message: error } : error) };
  if (hasDashboardCode(error)) added.add(body);
  return body;
}

/**
 * True for the response of an exception whose code came from `coded()`. The PostgREST, Supabase Auth and mobile
 * surfaces have their own published codes: their clients keep the code they got before the text had one of ours.
 */
export function hasDashboardCode(response: unknown): boolean {
  return typeof response === 'object' && response !== null && added.has(response);
}
