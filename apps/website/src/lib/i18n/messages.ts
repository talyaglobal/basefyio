/** Catalog helpers without I/O, so they can be tested. */
export type Messages = { [key: string]: string | Messages };

/** `over` on top of `base`, key by key. An empty or missing translation keeps the English text. */
export function mergeMessages(base: Messages, over: Messages | undefined): Messages {
  const out: Messages = { ...base };
  for (const [key, value] of Object.entries(over ?? {})) {
    const below = out[key];
    if (typeof value === "string") {
      if (value !== "" && typeof below !== "object") out[key] = value;
    } else if (value && typeof value === "object" && typeof below !== "string") {
      out[key] = mergeMessages(below ?? {}, value);
    }
  }
  return out;
}

/** The English text for a message that could not be shown, or "" when it needs values. Never the key. */
export function englishFallback(english: Messages, path: string): string {
  let node: string | Messages | undefined = english;
  for (const part of path.split(".")) node = typeof node === "object" ? node[part] : undefined;
  return typeof node === "string" && !/[{<]/.test(node) ? node : "";
}
