/** When a `banned_until` value ends: ms, Infinity for a ban without an end, null when it bans nobody now. */
export function banEnd(value: string | null | undefined, now = Date.now()): number | null {
  if (!value) return null;
  if (value.trim().toLowerCase() === 'infinity') return Infinity;
  const at = Date.parse(value);
  return at > now ? at : null;
}
