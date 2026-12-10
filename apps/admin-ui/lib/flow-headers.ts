/**
 * Secret headers of a flow's http.request action (#165). The API answers their values as "***" and
 * only keeps a stored value for the same URL, so the form has to let the user type it again or remove it.
 */
import type { FlowAction } from './types';

export const MASKED_HEADER_VALUE = '***';

/**
 * The header names the API masks (SENSITIVE_NAME in flows.service.ts): any name containing one of these
 * words, so Authorization, Cookie, apikey, X-Api-Key, X-Access-Token, X-Webhook-Secret and the like.
 */
const SECRET_HEADER_NAME = /auth|token|secret|key|passw|cookie|session|credential|signature/i;

export function isSecretHeader(name: string): boolean {
  return SECRET_HEADER_NAME.test(name);
}

export function secretHeaderNames(action: FlowAction): string[] {
  return Object.keys(action.headers ?? {}).filter(isSecretHeader);
}

/** Why a header of this name cannot be added, or null when it can. */
export function headerNameProblem(action: FlowAction, name: string): string | null {
  if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name)) return 'A header name has no spaces or colons.';
  const taken = Object.keys(action.headers ?? {}).some((k) => k.toLowerCase() === name.toLowerCase());
  return taken ? 'This header is already listed.' : null;
}

/** What the form sends for a typed value: an empty field means "keep the stored one" (the mask). */
export function withSecretHeader(action: FlowAction, name: string, typed: string): Record<string, string> {
  return { ...action.headers, [name]: typed === '' ? MASKED_HEADER_VALUE : typed };
}

export function withoutHeader(action: FlowAction, name: string): Record<string, string> {
  const headers = { ...action.headers };
  delete headers[name];
  return headers;
}

/** A masked value with no stored request to the same URL: the API will refuse the save. */
export function needsSecretAgain(action: FlowAction, name: string, stored: FlowAction[]): boolean {
  if (action.headers?.[name] !== MASKED_HEADER_VALUE) return false;
  return !stored.some(
    (s) =>
      s.type === 'http.request' &&
      String(s.url).trim() === String(action.url).trim() &&
      Object.keys(s.headers ?? {}).some((k) => k.toLowerCase() === name.toLowerCase()),
  );
}
