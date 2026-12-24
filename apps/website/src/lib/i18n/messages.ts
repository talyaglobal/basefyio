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

/** Freezes a catalog all the way down: it is shared between requests, so a write to it must fail. */
export function freezeMessages(messages: Messages): Messages {
  for (const value of Object.values(messages)) if (typeof value === "object") freezeMessages(value);
  return Object.freeze(messages);
}

/**
 * `load`, called once per language while `keep` is true: the catalogs of a build never change. A load
 * that failed is forgotten, so the next request tries again.
 */
export function oncePerLocale(load: (locale: string) => Promise<Messages>, keep: boolean): (locale: string) => Promise<Messages> {
  if (!keep) return load;
  const loaded = new Map<string, Promise<Messages>>();
  return (locale) => {
    let messages = loaded.get(locale);
    if (!messages) {
      messages = load(locale).then(freezeMessages);
      loaded.set(locale, messages);
      messages.catch(() => loaded.delete(locale));
    }
    return messages;
  };
}

/** The English text for a message that could not be shown, or "" when it needs values. Never the key. */
export function englishFallback(english: Messages, path: string): string {
  let node: string | Messages | undefined = english;
  for (const part of path.split(".")) node = typeof node === "object" ? node[part] : undefined;
  return typeof node === "string" && !/[{<]/.test(node) ? node : "";
}

/**
 * The parts of a catalog a client subtree reads, by path: "ui" for a whole namespace, "ui.copy" for
 * one group of it. A path the catalog does not have is a mistake in the code and throws.
 */
export function pickMessages(messages: Messages, paths: readonly string[]): Messages {
  let out: Messages = {};
  for (const path of paths) {
    const parts = path.split(".");
    let node: string | Messages | undefined = messages;
    for (const part of parts) node = typeof node === "object" ? node[part] : undefined;
    if (node === undefined) throw new Error(`pickMessages: no messages under "${path}"`);
    out = mergeMessages(out, parts.reduceRight<string | Messages>((value, part) => ({ [part]: value }), node) as Messages);
  }
  return out;
}
