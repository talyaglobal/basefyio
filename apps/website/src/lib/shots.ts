import manifest from "../../public/shots/manifest.json";
import { selectShot, type ShotEntry, type ShotManifest } from "./shots-select";

/*
 * The dashboard screenshots under public/shots, as scripts/evidence/shots.mjs wrote them: each
 * one captured from the live dashboard (e2e fixture project), light and dark, with the platform
 * version and the time of capture. The site prints that source under every shot. A visitor sees the
 * capture in their language where one exists, and the English one otherwise (shots-select.ts).
 */
export type ShotName =
  | "overview"
  | "tables"
  | "sql"
  | "rest"
  | "auth"
  | "storage"
  | "realtime"
  | "backup"
  | "branches"
  | "advisors";

export interface ShotFile {
  src: string;
  width: number;
  height: number;
}

export interface Shot {
  light: ShotFile;
  dark: ShotFile;
  version: string;
  capturedOn: string;
}

const toFile = (entry: ShotEntry): ShotFile => ({ src: `/shots/${entry.file}`, width: entry.width, height: entry.height });

export function getShot(name: ShotName, locale: string): Shot {
  const { light, dark } = selectShot(manifest as ShotManifest, name, locale);
  return {
    light: toFile(light),
    dark: toFile(dark),
    version: light.platformVersion,
    capturedOn: light.capturedAt.slice(0, 10),
  };
}

/**
 * True when the hero may show the screenshots: the manifest says they were captured from the demo
 * project (`source: "demo"`) and holds the three views. Until then the hero keeps its drawn windows,
 * so a capture of a test project never reaches the home page.
 */
export function heroShotsReady(): boolean {
  const m = manifest as { source?: string; shots: Array<{ name: string; theme: string }> };
  if (m.source !== "demo") return false;
  return (["tables", "sql", "rest"] as const).every((n) =>
    (["light", "dark"] as const).every((t) => m.shots.some((s) => s.name === n && s.theme === t)),
  );
}

/** True when the manifest holds both themes of a shot; the hero slider shows only the slides whose shots exist. */
export function hasShot(name: ShotName): boolean {
  return (["light", "dark"] as const).every((t) => manifest.shots.some((s) => s.name === name && s.theme === t));
}
