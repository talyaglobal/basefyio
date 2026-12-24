/**
 * Runs once when the server starts, before the first request: reads the platform data that every page shows, so the
 * first visitor of a new pod does not wait for the API. Nothing waits for it, and a failure changes nothing: the page
 * then reads the data itself. `next build` reads nothing (lib/upstream-json.ts).
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { warmPlatformData } = await import("@/lib/warm-platform-data");
  warmPlatformData();
}
