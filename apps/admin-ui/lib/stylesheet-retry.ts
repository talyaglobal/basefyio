/**
 * A stylesheet of this build can fail to load while a release is rolling out: the page comes from a
 * new pod and the file is asked from an old one, which does not have it yet. The page then stays
 * unstyled. Asking again a moment later reaches a pod that has the file, without reloading the page.
 */
export const STYLESHEET_RETRY_DELAYS_MS = [500, 1500, 3000, 6000, 10000];

const retrying = new Set<string>();

/**
 * Whether a stylesheet of a loaded page never arrived. A browser gives a failed <link> either no
 * sheet at all or an empty one (Chrome, on a 404). Ask only after the window has loaded.
 */
export function stylesheetFailed(link: HTMLLinkElement): boolean {
  if (!link.sheet) return true;
  try {
    return link.sheet.cssRules.length === 0;
  } catch {
    return false;
  }
}

/**
 * Adds a copy of `link` right after it (same place in the cascade) until one loads. The original
 * element stays, since React keeps track of it. `onGiveUp` runs when every attempt failed.
 */
export function retryStylesheet(
  link: HTMLLinkElement,
  onGiveUp: () => void,
  delays: number[] = STYLESHEET_RETRY_DELAYS_MS,
): void {
  const href = link.href;
  if (retrying.has(href)) return;
  retrying.add(href);

  const attempt = (i: number) => {
    if (i >= delays.length) {
      onGiveUp();
      return;
    }
    setTimeout(() => {
      const copy = link.ownerDocument.createElement('link');
      copy.rel = 'stylesheet';
      copy.href = href;
      copy.dataset.retry = String(i + 1);
      copy.onload = () => retrying.delete(href);
      copy.onerror = () => {
        copy.remove();
        attempt(i + 1);
      };
      link.after(copy);
    }, delays[i]);
  };
  attempt(0);
}
