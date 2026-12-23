/**
 * The dashboard writes `basefyio_logged_in` on the parent domain; `bf_logged_in` is the older
 * name of the same marker. Either one set to "1" means the visitor has a session there.
 */
export const SIGNED_IN_MARKERS = ["bf_logged_in", "basefyio_logged_in"];

export function hasSignedInMarker(valueOf: (cookie: string) => string | undefined): boolean {
  return SIGNED_IN_MARKERS.some((key) => valueOf(key) === "1");
}
