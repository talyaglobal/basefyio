/*
 * Which capture of a dashboard screen a visitor sees: the one in their language when the manifest
 * holds it in both themes, otherwise the English one. Pure, so it is tested without the manifest.
 */
export interface ShotEntry {
  name: string;
  theme: string;
  file: string;
  width: number;
  height: number;
  capturedAt: string;
  platformVersion: string;
}

export interface ShotManifest {
  /** The English captures, under public/shots. */
  shots: ShotEntry[];
  /** Captures in other languages, by locale code; their files are under public/shots/<locale>. */
  localized?: Record<string, ShotEntry[]>;
}

export function selectShot(manifest: ShotManifest, name: string, locale: string): { light: ShotEntry; dark: ShotEntry } {
  const pair = (entries: ShotEntry[] | undefined) => {
    const light = entries?.find((s) => s.name === name && s.theme === "light");
    const dark = entries?.find((s) => s.name === name && s.theme === "dark");
    return light && dark ? { light, dark } : undefined;
  };
  // Both themes or neither: a page never mixes languages when the reader switches the theme.
  const found = pair(manifest.localized?.[locale]) ?? pair(manifest.shots);
  if (!found) throw new Error(`public/shots/manifest.json has no ${name} in both themes`);
  return found;
}
