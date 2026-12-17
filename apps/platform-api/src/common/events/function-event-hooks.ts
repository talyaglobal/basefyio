/**
 * Process-wide hooks for Functions event triggers (Stage 16): auth user events and storage object events.
 *
 * The emitting side (KeycloakAdminService, the sign-in paths, StorageCatalogService) calls `emit*` after the change
 * succeeded; Functions subscribes once at start. A module-level registry instead of a Nest provider, so neither side
 * has to import the other's module (AuthModule and StorageModule are below EdgeFunctionsModule).
 *
 * `emit*` costs nothing while nobody listens, never throws and never waits: a listener that fails is logged by the
 * listener itself, and the auth or storage request that caused the event is never slowed or failed by it.
 */

export type AuthUserEventName = 'user.created' | 'user.signed_in' | 'user.deleted';
export interface AuthUserEvent {
  /** The project's Keycloak realm. */
  realm: string;
  userId: string;
  event: AuthUserEventName;
}

export type StorageObjectEventName = 'object.created' | 'object.deleted';
export interface StorageObjectEvent {
  projectId: string;
  bucket: string;
  name: string;
  event: StorageObjectEventName;
  size?: number;
  contentType?: string;
}

type Listener<T> = (e: T) => void;
const authListeners: Array<Listener<AuthUserEvent>> = [];
const storageListeners: Array<Listener<StorageObjectEvent>> = [];

function add<T>(list: Array<Listener<T>>, l: Listener<T>): () => void {
  list.push(l);
  return () => {
    const i = list.indexOf(l);
    if (i >= 0) list.splice(i, 1);
  };
}

function emit<T>(list: Array<Listener<T>>, e: T): void {
  for (const l of list) {
    try {
      l(e);
    } catch {
      /* a listener never fails the request that emitted */
    }
  }
}

export function onAuthUserEvent(l: Listener<AuthUserEvent>): () => void {
  return add(authListeners, l);
}

export function emitAuthUserEvent(e: AuthUserEvent): void {
  if (!authListeners.length || !e.realm || !e.userId) return;
  emit(authListeners, e);
}

export function onStorageObjectEvent(l: Listener<StorageObjectEvent>): () => void {
  return add(storageListeners, l);
}

export function emitStorageObjectEvent(e: StorageObjectEvent): void {
  if (!storageListeners.length || !e.projectId || !e.bucket || !e.name) return;
  emit(storageListeners, e);
}

/** True while something listens to storage events (a caller can skip building a list of events). */
export function storageEventsWanted(): boolean {
  return storageListeners.length > 0;
}

/** The `sub` claim of a JWT without verifying it (the identity server just issued it), or null. */
export function subjectOf(accessToken: string | null | undefined): string | null {
  if (typeof accessToken !== 'string') return null;
  const parts = accessToken.split('.');
  if (parts.length !== 3) return null;
  try {
    const sub = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'))?.sub;
    return typeof sub === 'string' && sub ? sub : null;
  } catch {
    return null;
  }
}
