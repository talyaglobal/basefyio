/**
 * Secret headers of a flow's http.request action (#165). The API answers their values as "***" and
 * only keeps a stored value for the same URL, so the form has to let the user type it again or remove it.
 */
import type { FlowAction } from './types';

export const MASKED_HEADER_VALUE = '***';

/** The header names the API masks (flows.service.ts). */
const SECRET_HEADERS = [
  'authorization',
  'x-api-key',
  'x-auth-token',
  'x-secret',
  'x-webhook-secret',
  'proxy-authorization',
];

export function secretHeaderNames(action: FlowAction): string[] {
  return Object.keys(action.headers ?? {}).filter((n) => SECRET_HEADERS.includes(n.toLowerCase()));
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
