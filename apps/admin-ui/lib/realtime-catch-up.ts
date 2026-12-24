/** A release or an outage drops every stream at once; the reads that follow are spread over this window. */
export const CATCH_UP_SPREAD_MS = 5_000;

/**
 * Reload once after a dropped live stream is back, because events sent in between never arrive. A hidden tab waits
 * until it is looked at.
 */
export function catchUpOnReconnect(refresh: () => void | Promise<void>, random: () => number = Math.random) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let waiting = false;
  const hidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden';

  const onVisible = () => {
    if (hidden()) return;
    stopWaiting();
    void refresh();
  };
  const stopWaiting = () => {
    if (waiting) document.removeEventListener('visibilitychange', onVisible);
    waiting = false;
  };

  return {
    reconnected() {
      if (timer || waiting) return;
      timer = setTimeout(() => {
        timer = null;
        if (!hidden()) return void refresh();
        waiting = true;
        document.addEventListener('visibilitychange', onVisible);
      }, random() * CATCH_UP_SPREAD_MS);
    },
    cancel() {
      if (timer) clearTimeout(timer);
      timer = null;
      stopWaiting();
    },
  };
}
