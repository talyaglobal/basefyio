/**
 * Joins class names, skipping empty values. There is no class merging: primitives never set
 * two utilities for the same property, so a className passed in only adds.
 */
export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

/** Throws during rendering (and so fails a static build) when a required text value is empty. */
export function requireText(value: string | undefined | null, what: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`basefyio ui: ${what} is required and must not be empty.`);
  }
  return value;
}
