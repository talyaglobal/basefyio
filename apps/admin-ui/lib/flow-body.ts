/**
 * The body field of a flow's http.request action (#165). The form keeps what the user types as text
 * and turns a JSON object or array into JSON only when the flow is saved.
 */
import type { FlowAction } from './types';

export function bodyText(body: unknown): string {
  if (body === undefined) return '';
  return typeof body === 'string' ? body : JSON.stringify(body, null, 2);
}

/** Text that looks like JSON but does not parse. A leading "{{" is a template placeholder. */
export function bodyProblem(body: unknown): string | null {
  if (typeof body !== 'string' || !/^\s*(\{(?!\{)|\[)/.test(body)) return null;
  try {
    JSON.parse(body);
    return null;
  } catch {
    return 'The body is not valid JSON.';
  }
}

/** The action as it is saved. A text body the stored flow already has is left as it is. */
export function withParsedBody(action: FlowAction, stored: FlowAction[]): FlowAction {
  const { body } = action;
  if (action.type !== 'http.request' || typeof body !== 'string' || !/^\s*(\{(?!\{)|\[)/.test(body)) return action;
  if (stored.some((s) => s.body === body)) return action;
  try {
    return { ...action, body: JSON.parse(body) };
  } catch {
    return action;
  }
}
