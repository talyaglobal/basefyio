import type { Page, Request } from '@playwright/test';

/**
 * Waits until the page has stopped loading. Playwright's `networkidle` never comes on a signed-in
 * page, because the live notification stream stays open, so every check sat out its full timeout.
 * Here open streams and embedded frames do not count. Call it before `goto`, await the result after it:
 *
 *   const settled = watchLoading(page);
 *   await page.goto(url);
 *   await settled();
 *
 * Resolves after `quietMs` without a pending request, or after `timeout` at the latest; it never fails a test.
 */
export function watchLoading(page: Page, quietMs = 1_000) {
  const pending = new Set<Request>();
  let lastChange = Date.now();
  // Embedded frames (the payment form) keep requests of their own open.
  const fromPage = (request: Request) => {
    try {
      return request.frame() === page.mainFrame();
    } catch {
      return true; // a navigation request has no frame yet
    }
  };
  const drop = (request: Request) => {
    if (pending.delete(request)) lastChange = Date.now();
  };
  page.on('request', (request) => {
    if (['eventsource', 'websocket'].includes(request.resourceType()) || !fromPage(request)) return;
    pending.add(request);
    lastChange = Date.now();
  });
  page.on('requestfinished', drop);
  page.on('requestfailed', drop);
  page.on('response', (response) => {
    if ((response.headers()['content-type'] ?? '').startsWith('text/event-stream')) drop(response.request());
  });
  return async (timeout = 20_000) => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline && (pending.size > 0 || Date.now() - lastChange < quietMs)) {
      await new Promise((r) => setTimeout(r, 50));
    }
  };
}
