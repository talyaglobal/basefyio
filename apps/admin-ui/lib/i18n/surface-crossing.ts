import type { AnyLocaleCode } from '@basefyio/i18n';
import { uiSurface, type UiSurface } from '@/lib/i18n/surface';

/** The language and the menu of each surface for this visitor, as the server resolved them. */
export type SurfaceLanguages = Record<UiSurface, { locale: AnyLocaleCode; enabled: readonly AnyLocaleCode[] }>;

/** The page this document was loaded with, and the surface the server gave it. */
export interface DocumentStart {
  pathname: string;
  surface: UiSurface;
}

/**
 * A client-side navigation keeps the root layout, and with it <html lang>, the shared texts and the
 * number formats. From the sign-in pages into the dashboard that would carry a language over that the
 * dashboard does not have. So the surface of the page on screen is worked out again here, and `reload`
 * asks for a new document when that surface speaks another language than the one on screen.
 *
 * INVARIANT: no loop. `reload` is only ever true on another path than the document was loaded with, and
 * after the reload that path is the loaded one, whatever the server answers. The server's own surface is
 * used there, so a proxy that hides the host cannot make the two sides disagree.
 */
export function surfaceOnScreen(
  start: DocumentStart,
  pathname: string,
  host: () => string,
  shown: AnyLocaleCode,
  languages: SurfaceLanguages,
): { surface: UiSurface; reload: boolean } {
  if (pathname === start.pathname) return { surface: start.surface, reload: false };
  const surface = uiSurface(host(), pathname);
  return { surface, reload: languages[surface].locale !== shown };
}
