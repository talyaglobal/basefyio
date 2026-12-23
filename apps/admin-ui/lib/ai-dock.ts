/**
 * The docked AI panel (lg and up) publishes its width as the CSS variable --ai-dock-w on <html>, so fixed
 * elements elsewhere in the dashboard (the What's New card) can stay clear of it instead of covering the
 * panel's bottom area (Pro notice and message box).
 */
export const AI_DOCK_VAR = '--ai-dock-w';
export const AI_CLOSED_STRIP_PX = 40;

/**
 * From this viewport width up (Tailwind `lg`) an open side panel (the AI panel, the page guide) docks beside the page
 * and the page narrows by the panel's width. Below it the panel is a drawer over the page with a backdrop.
 */
export const AI_DOCK_MIN_VIEWPORT_PX = 1024;

/** Below this width the page guide and the AI panel do not fit together beside the page: the AI panel wins. */
export const BOTH_PANELS_MIN_VIEWPORT_PX = 1440;

/** True when the open panel docks beside the page, false when it overlays it. */
export function isAiPanelDocked(viewportWidthPx: number): boolean {
  return viewportWidthPx >= AI_DOCK_MIN_VIEWPORT_PX;
}

/**
 * Layout classes of the open panel (written out in full so Tailwind sees them). `lg:` is Tailwind's 1024 px
 * screen and `max-[1023px]` is one pixel below it; both must stay equal to AI_DOCK_MIN_VIEWPORT_PX (the unit test checks it).
 * Do not write `min-[...]` here: the project's Tailwind setup does not generate it, so the rule silently never applies.
 * Docked, the width is capped at 35vw so the page keeps its room; as a drawer it is a fixed-width side sheet that
 * never covers the whole view (the backdrop stays visible at its left).
 */
export const AI_PANEL_OPEN_CLASSES =
  'flex shrink-0 lg:w-[var(--ai-w)] lg:max-w-[35vw] ' +
  'max-[1023px]:fixed max-[1023px]:bottom-0 max-[1023px]:right-0 max-[1023px]:top-[var(--header-h,3.5rem)] ' +
  'max-[1023px]:z-40 max-[1023px]:w-[min(88vw,var(--ai-w))] max-[1023px]:shadow-float';

const aiOpenListeners = new Set<() => void>();
let aiOpenNow = false;

/** The AI panels tell the page guide whether they are open (so it can step aside on a narrow desktop). */
export function setAiPanelOpenSignal(open: boolean) {
  if (aiOpenNow === open) return;
  aiOpenNow = open;
  aiOpenListeners.forEach((l) => l());
}

export function subscribeAiPanelOpen(l: () => void) {
  aiOpenListeners.add(l);
  return () => {
    aiOpenListeners.delete(l);
  };
}

export function getAiPanelOpenSignal(): boolean {
  return aiOpenNow;
}

type StyleHost = { style: { setProperty(name: string, value: string): void; removeProperty(name: string): unknown } };

/** Publish the docked width in px, or pass null when no panel is docked. Returns a cleanup that clears it. */
export function publishAiDockWidth(host: StyleHost, widthPx: number | null): () => void {
  if (widthPx == null || !Number.isFinite(widthPx) || widthPx <= 0) host.style.removeProperty(AI_DOCK_VAR);
  else host.style.setProperty(AI_DOCK_VAR, `${Math.round(widthPx)}px`);
  return () => host.style.removeProperty(AI_DOCK_VAR);
}
