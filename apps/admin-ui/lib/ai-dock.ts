/**
 * The docked AI panel (md and up) publishes its width as the CSS variable --ai-dock-w on <html>, so fixed
 * elements elsewhere in the dashboard (the What's New card) can stay clear of it instead of covering the
 * panel's bottom area (Pro notice and message box).
 */
export const AI_DOCK_VAR = '--ai-dock-w';
export const AI_CLOSED_STRIP_PX = 40;

type StyleHost = { style: { setProperty(name: string, value: string): void; removeProperty(name: string): unknown } };

/** Publish the docked width in px, or pass null when no panel is docked. Returns a cleanup that clears it. */
export function publishAiDockWidth(host: StyleHost, widthPx: number | null): () => void {
  if (widthPx == null || !Number.isFinite(widthPx) || widthPx <= 0) host.style.removeProperty(AI_DOCK_VAR);
  else host.style.setProperty(AI_DOCK_VAR, `${Math.round(widthPx)}px`);
  return () => host.style.removeProperty(AI_DOCK_VAR);
}
