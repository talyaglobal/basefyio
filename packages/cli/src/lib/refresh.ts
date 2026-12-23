/** The saved session, read again on every call: another command may have changed it meanwhile. */
export interface SessionStore {
  read(): { accessToken?: string; refreshToken?: string };
  save(tokens: { accessToken: string; refreshToken?: string }): void;
  clear(): void;
}

export type RefreshOutcome =
  | { kind: 'ok'; accessToken: string }
  | { kind: 'none' }
  /** The server refused the token itself: the user has to log in again. */
  | { kind: 'refused'; status: number; message: string }
  /** No answer, a rate limit or a server error: says nothing about the session. */
  | { kind: 'transient'; message: string };

type Post = (refreshToken: string) => Promise<{ accessToken?: string; refreshToken?: string }>;

/**
 * Renews the saved session. Calls made at the same time share one request, and a session that
 * another command renewed or replaced meanwhile is used instead of being cleared.
 */
export function createRefresher(store: SessionStore, post: Post): () => Promise<RefreshOutcome> {
  let inFlight: Promise<RefreshOutcome> | null = null;

  const run = async (): Promise<RefreshOutcome> => {
    const used = store.read().refreshToken;
    if (!used) return { kind: 'none' };
    try {
      const fresh = await post(used);
      if (!fresh?.accessToken) return { kind: 'transient', message: 'The server sent no token' };
      // A logout or another login in the meantime wins over this answer.
      const now = store.read();
      if (now.refreshToken !== used) {
        return now.accessToken && now.refreshToken ? { kind: 'ok', accessToken: now.accessToken } : { kind: 'none' };
      }
      store.save({ accessToken: fresh.accessToken, refreshToken: fresh.refreshToken });
      return { kind: 'ok', accessToken: fresh.accessToken };
    } catch (err: any) {
      const status: number | undefined = err?.response?.status;
      const body = err?.response?.data;
      const message = String(body?.message || body?.error || err?.message || 'Refresh failed');
      if (status !== 400 && status !== 401) return { kind: 'transient', message };
      const now = store.read();
      if (now.refreshToken !== used && now.accessToken && now.refreshToken) {
        return { kind: 'ok', accessToken: now.accessToken };
      }
      store.clear();
      return { kind: 'refused', status, message };
    }
  };

  return () => {
    inFlight ??= run().finally(() => {
      inFlight = null;
    });
    return inFlight;
  };
}
