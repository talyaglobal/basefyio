/**
 * The session ended elsewhere (feedback #620): another tab signed out, so this tab has no token
 * and no refresh cookie left. A save then used to fail with a bare "Unauthorized". The request
 * layer now raises this message and announces it; the dashboard shows a banner with a sign-in
 * action. Nothing is redirected, so what the user typed stays on screen.
 */
export const SESSION_ENDED_MESSAGE = 'Your session has ended. Sign in again to continue; what you typed here is kept until you do.';
export const SESSION_ENDED_CODE = 'SESSION_ENDED';
export const SESSION_ENDED_EVENT = 'basefyio:session-ended';

export function isSessionEndedError(err: unknown): boolean {
  return (err as { code?: unknown } | null)?.code === SESSION_ENDED_CODE;
}

/** The error a request raises when it was refused for a missing session. */
export function sessionEndedError(): Error & { code: string; status: number } {
  const err = new Error(SESSION_ENDED_MESSAGE) as Error & { code: string; status: number };
  err.code = SESSION_ENDED_CODE;
  err.status = 401;
  return err;
}

/** Tell the dashboard; only inside the signed-in area, where a refused request means the session is gone. */
export function announceSessionEnded(): void {
  if (typeof window === 'undefined') return;
  if (!window.location.pathname.startsWith('/dashboard')) return;
  window.dispatchEvent(new CustomEvent(SESSION_ENDED_EVENT));
}

/** Where the sign-in action goes: the login page, returning to the page the user is on. */
export function signInHref(pathname: string, search = ''): string {
  return `/login?next=${encodeURIComponent(pathname + search)}`;
}
