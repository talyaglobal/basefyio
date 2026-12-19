/**
 * The docked AI panel (md and up) publishes its width as the CSS variable --ai-dock-w on <html>, so fixed
 * elements elsewhere in the dashboard (the What's New card) can stay clear of it instead of covering the
 * panel's bottom area (Pro notice and message box).
 */
export const AI_DOCK_VAR = '--ai-dock-w';
export const AI_CLOSED_STRIP_PX = 40;

/**
 * Below this viewport width the open panel floats over the page (fixed, from the right, under the header)
 * instead of taking its width out of the content: at ~1232 px a docked 380 px panel squeezed the sidebar,
 * toolbars and cards. From here up it docks beside the page as before.
 */
export const AI_DOCK_MIN_VIEWPORT_PX = 1440;

/** True when the open panel docks beside the page, false when it overlays it. */
export function isAiPanelDocked(viewportWidthPx: number): boolean {
  return viewportWidthPx >= AI_DOCK_MIN_VIEWPORT_PX;
}

/**
 * Layout classes of the open panel (written out in full so Tailwind sees them). The `[1439px]` / `[1440px]`
 * pair must stay equal to AI_DOCK_MIN_VIEWPORT_PX - 1 / AI_DOCK_MIN_VIEWPORT_PX (the unit test checks it).
 */
export const AI_PANEL_OPEN_CLASSES =
  'flex shrink-0 min-[1440px]:w-[var(--ai-w)] ' +
  'max-[1439px]:fixed max-[1439px]:bottom-0 max-[1439px]:right-0 max-[1439px]:top-[var(--header-h,3.5rem)] ' +
  'max-[1439px]:z-40 max-[1439px]:w-[min(100vw,var(--ai-w))] max-[1439px]:shadow-float';

type StyleHost = { style: { setProperty(name: string, value: string): void; removeProperty(name: string): unknown } };

/** Publish the docked width in px, or pass null when no panel is docked. Returns a cleanup that clears it. */
export function publishAiDockWidth(host: StyleHost, widthPx: number | null): () => void {
  if (widthPx == null || !Number.isFinite(widthPx) || widthPx <= 0) host.style.removeProperty(AI_DOCK_VAR);
  else host.style.setProperty(AI_DOCK_VAR, `${Math.round(widthPx)}px`);
  return () => host.style.removeProperty(AI_DOCK_VAR);
}
