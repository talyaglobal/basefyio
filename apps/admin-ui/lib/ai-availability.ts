/**
 * The AI panel's restriction state (#301, #352). On a plan without the
 * assistant the panel looked fully usable and a sent message got no reply
 * (POST /ai/chat answered 403 and the panel stayed silent). The panel now asks
 * GET /ai/availability up front and shows the refusal in the conversation.
 */
export interface AiAvailability {
  available: boolean;
  code?: string;
  message?: string;
}

export const AI_PLAN_REQUIRED = 'AI_PLAN_REQUIRED';

/** A refusal that means "this plan has no assistant", from its code or (older APIs) its text. */
export function isPlanRefusal(err: unknown): boolean {
  const e = err as { code?: unknown; message?: unknown; status?: unknown } | null;
  if (!e) return false;
  if (e.code === AI_PLAN_REQUIRED) return true;
  return e.status === 403 && /Pro plan and above/i.test(String(e.message ?? ''));
}

/** The text shown in the conversation when a message got no reply. */
export function aiErrorText(err: unknown): string {
  const e = err as { message?: unknown; status?: unknown } | null;
  const msg = typeof e?.message === 'string' && e.message.trim() ? e.message.trim() : '';
  if (isPlanRefusal(err)) return msg || 'The AI assistant is available on the Pro plan and above.';
  if (e?.status === 403) return msg || 'You do not have access to the AI assistant here.';
  return msg ? `The assistant could not answer: ${msg}` : 'The assistant could not answer. Try again.';
}

/** The availability after a failed send: a plan refusal turns the panel off. */
export function availabilityAfterError(current: AiAvailability | null, err: unknown): AiAvailability | null {
  if (!isPlanRefusal(err)) return current;
  return { available: false, code: AI_PLAN_REQUIRED, message: aiErrorText(err) };
}
