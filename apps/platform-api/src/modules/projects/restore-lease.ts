import { randomBytes } from 'crypto';

/**
 * A lease shared by every API replica for one restore target (#529).
 *
 * The in-process guard of #412 only sees the requests of its own replica; with two replicas a
 * second POST for the same restore (a second click after a reload, a browser re-sending the
 * request on a dropped connection) can land on the other one and run the whole restore again,
 * taking a second "pre-restore" copy of a database that the first run already overwrote.
 *
 * The lease is a Redis key set with NX on the durable connection and renewed while the restore
 * runs, so a replica that dies mid-restore frees it within {@link RESTORE_LEASE_TTL_MS}. When
 * Redis cannot be reached the restore goes ahead on the in-process guard alone, as before.
 */
export const RESTORE_LEASE_TTL_MS = 60_000;

const RENEW_IF_OWNED = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('PEXPIRE', KEYS[1], ARGV[2])
end
return 0`;
const RELEASE_IF_OWNED = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0`;

/** The two ioredis calls the lease needs. */
export interface LeaseClient {
  set(key: string, value: string, px: 'PX', ttlMs: number, nx: 'NX'): Promise<unknown>;
  eval(script: string, numKeys: number, ...args: (string | number)[]): Promise<unknown>;
}

export interface RestoreLease {
  release(): Promise<void>;
}

/**
 * Takes the lease on `key`. Resolves to the lease, or null when another replica holds it.
 * `onUnavailable` is told when Redis failed, and a no-op lease comes back (fail open).
 */
export async function acquireRestoreLease(
  client: LeaseClient | null | undefined,
  key: string,
  onUnavailable: (err: unknown) => void = () => undefined,
  ttlMs = RESTORE_LEASE_TTL_MS,
): Promise<RestoreLease | null> {
  const noop: RestoreLease = { release: async () => undefined };
  if (!client) return noop;
  const token = `${process.pid}:${randomBytes(8).toString('hex')}`;
  try {
    const res = await client.set(key, token, 'PX', ttlMs, 'NX');
    if (res !== 'OK') return null;
  } catch (err) {
    onUnavailable(err);
    return noop;
  }
  const timer = setInterval(() => {
    client.eval(RENEW_IF_OWNED, 1, key, token, ttlMs).catch(() => undefined);
  }, Math.max(1_000, Math.floor(ttlMs / 3)));
  timer.unref?.();
  return {
    release: async () => {
      clearInterval(timer);
      // The TTL frees it if this fails.
      await client.eval(RELEASE_IF_OWNED, 1, key, token).catch(() => undefined);
    },
  };
}

/**
 * What one restore is exclusive on: the project it overwrites, so no two restores (of any backup)
 * write into the same project at once; for a restore as a new project, the backup itself.
 */
export function restoreLeaseKey(bucket: string, objectKey: string, existingProjectId?: string | null): string {
  const target = existingProjectId?.trim();
  return target ? `bf:restore-lock:project:${target}` : `bf:restore-lock:backup:${bucket}/${objectKey}`;
}
