/** The optional input of a manual run (#362), typed as JSON text in the dashboard. */
export type RunInput = { input: unknown; error: null } | { input: undefined; error: string };

/** Blank text means "no input"; anything else must be one JSON value. */
export function parseRunInput(text: string): RunInput {
  if (!text.trim()) return { input: undefined, error: null };
  try {
    return { input: JSON.parse(text), error: null };
  } catch (e) {
    return { input: undefined, error: `The input is not valid JSON: ${(e as Error).message}` };
  }
}
