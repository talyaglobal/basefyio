import manifest from "../../public/shots/manifest.json";

/*
 * The dashboard screenshots under public/shots, as scripts/evidence/shots.mjs wrote them: each
 * one captured from the live dashboard (e2e fixture project), light and dark, with the platform
 * version and the time of capture. The site prints that source under every shot.
 */
export type ShotName = "overview" | "tables" | "sql";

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
