import manifest from "../../public/shots/manifest.json";

/*
 * The dashboard screenshots under public/shots, as scripts/evidence/shots.mjs wrote them: each
 * one captured from the live dashboard (e2e fixture project), light and dark, with the platform
 * version and the time of capture. The site prints that source under every shot.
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

function file(name: ShotName, theme: "light" | "dark"): ShotFile {
  const entry = manifest.shots.find((s) => s.name === name && s.theme === theme);
  if (!entry) throw new Error(`public/shots/manifest.json has no ${name}-${theme}`);
  return { src: `/shots/${entry.file}`, width: entry.width, height: entry.height };
}

export function getShot(name: ShotName): Shot {
  const light = manifest.shots.find((s) => s.name === name && s.theme === "light");
  return {
    light: file(name, "light"),
    dark: file(name, "dark"),
    version: light?.platformVersion ?? "",
    capturedOn: light?.capturedAt.slice(0, 10) ?? "",
  };
}

/** "Captured from the dashboard, v5.5.8, 2026-12-15." */
export function shotSourceLine(name: ShotName = "overview"): string {
  const s = getShot(name);
  return `Captured from the dashboard, v${s.version}, ${s.capturedOn}.`;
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
