/** Room for a clock that differs from the server's. */
const CLOCK_ROOM_MS = 10 * 60_000;

/**
 * Whether a listed project is the one a create request without a clear answer made. The name alone
 * does not say so: an older project can carry it.
 */
export function createdByThisRequest(
  project: { name: string; createdAt: string },
  name: string,
  startedAt: number,
): boolean {
  if (project.name.trim() !== name.trim()) return false;
  const createdAt = Date.parse(project.createdAt);
  return Number.isFinite(createdAt) && createdAt >= startedAt - CLOCK_ROOM_MS;
}
