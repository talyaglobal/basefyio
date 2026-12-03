/**
 * When a backup object was actually taken.
 *
 * Every backup key carries the moment it was made, written as
 * `new Date().toISOString().replace(/[:.]/g, '-')`, e.g.
 * `<projectId>/<jobId>-auto-backup-<slug>-2026-11-22T03-00-12-345Z.zip`,
 * `<projectId>/base/2026-11-22T02-00-03-120Z.dump` or
 * `_cluster/base/2026-11-22T02-00-01-004Z/base.tar.gz`.
 *
 * The object's `lastModified` is only when the storage server received the
 * file. Copying a bucket to another store (the move to the cluster on
 * 2026-11-26) resets it for every object, so ages, retention and "taken at"
 * labels based on it all jumped to the copy date (#289). The key's stamp
 * survives any copy, so it wins; `lastModified` is the fallback for a key
 * without one.
 */
const STAMP = /(\d{4})-(\d{2})-(\d{2})T(\d{2})-(\d{2})-(\d{2})(?:-(\d{1,3}))?Z/g;

export function stampFromKey(key: string): Date | null {
  let last: RegExpExecArray | null = null;
  STAMP.lastIndex = 0;
  for (let m = STAMP.exec(key); m; m = STAMP.exec(key)) last = m;
  if (!last) return null;
  const [, y, mo, d, h, mi, s, ms] = last;
  const at = Date.UTC(+y, +mo - 1, +d, +h, +mi, +s, ms ? +ms.padEnd(3, '0') : 0);
  return Number.isFinite(at) ? new Date(at) : null;
}

export function backupTakenAt(obj: { name: string; lastModified: Date }): Date {
  const stamped = stampFromKey(obj.name);
  // A stamp later than the object itself cannot be right (a slug that happens
  // to look like a date); the storage time is then the better answer.
  if (stamped && stamped.getTime() <= obj.lastModified.getTime() + 60_000) return stamped;
  return obj.lastModified;
}
