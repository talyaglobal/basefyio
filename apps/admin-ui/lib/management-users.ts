/**
 * The notice above the management user list when Keycloak did not return the sign-in state of
 * some rows in time (#383); `null` when every row is known.
 */
export function signInStateNotice(unavailable: number | undefined): string | null {
  const n = Math.max(0, Math.floor(unavailable ?? 0));
  if (n === 0) return null;
  const who = n === 1 ? '1 user' : `${n} users`;
  const shows = n === 1 ? 'it shows' : 'they show';
  return `The sign-in state of ${who} could not be read right now; ${shows} as Unknown. Reload the page to try again.`;
}
