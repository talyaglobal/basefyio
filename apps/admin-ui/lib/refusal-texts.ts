/**
 * Lets the request layer wait for the texts of the API's error codes before it reports a refused request.
 * They are a catalog of their own that no page carries (components/server-error-texts.tsx registers the
 * download). No import here: lib/api.ts is also read by specs of the API.
 */
let loader: (() => Promise<unknown>) | undefined;
let gaveUp = false;

/** How long the first refused request may wait; after that it reads as the server wrote it. */
export const REFUSAL_TEXT_WAIT_MS = 1500;

export function setRefusalTextLoader(load: (() => Promise<unknown>) | undefined): void {
  loader = load;
  gaveUp = false;
}

/** Never rejects, and makes a page wait at most once. */
export async function refusalTextsReady(): Promise<void> {
  if (!loader || gaveUp) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      gaveUp = true;
      resolve();
    }, REFUSAL_TEXT_WAIT_MS);
  });
  await Promise.race([loader().catch(() => undefined), late]);
  clearTimeout(timer);
}
