import "server-only";
import fs from "node:fs";
import path from "node:path";
import matter from "gray-matter";
import { withRecordTexts } from "@/lib/content/record-text";
import { hasTranslation, type ContentKind } from "./translations";

/**
 * The translated long texts: content/i18n/<language>/<kind>/<slug>, next to src/. Which of them exist is decided
 * by hasTranslation() alone, so a body, its <head> and its lang attribute cannot disagree. The standalone build
 * carries the folder (next.config.mjs outputFileTracingIncludes).
 */
const DIR = path.join(process.cwd(), "content/i18n");

type Kind = ContentKind | "function-templates";

/** The last files read. They change only with a release; `next dev` reads them again. */
const KEEP = 400;
const kept = new Map<string, unknown>();

function read<T>(name: string, parse: (raw: string) => T): T | null {
  if (kept.has(name)) return kept.get(name) as T | null;
  let value: T | null = null;
  try {
    value = parse(fs.readFileSync(path.join(DIR, name), "utf8"));
  } catch (error) {
    // The list and the files are checked together (scripts/i18n-verify.mjs), so this is a broken image: say so, show English.
    console.error("[i18n]", name, error instanceof Error ? error.message : error);
  }
  if (process.env.NODE_ENV === "production") {
    kept.set(name, value);
    if (kept.size > KEEP) kept.delete(kept.keys().next().value as string);
  }
  return value;
}

const exists = (kind: Kind, slug: string, locale: string) => locale !== "en" && hasTranslation(kind as ContentKind, slug, locale);

export interface TranslatedPage {
  data: Record<string, unknown>;
  content: string;
}

/** A documentation page or a blog post in `locale`, or null where it is shown in English. */
export function translatedPage(kind: "docs" | "blog", slug: string, locale: string): TranslatedPage | null {
  // `{}`: gray-matter otherwise keeps every file it ever read in a cache of its own.
  return exists(kind, slug, locale) ? read(`${locale}/${kind}/${slug}.mdx`, (raw) => { const { data, content } = matter(raw, {}); return { data, content }; }) : null;
}

/** The texts of a record in `locale` by their path, or null where it is shown in English. */
export function translatedTexts(kind: Kind, slug: string, locale: string): Record<string, string> | null {
  return exists(kind, slug, locale) ? read(`${locale}/${kind}/${slug}.json`, (raw) => JSON.parse(raw) as Record<string, string>) : null;
}

/** The record as this language shows it: translated, or the English one while it has no translation. */
export function localizeRecord<T extends { slug: string }>(kind: "compare" | "guides" | "learn" | "integrations" | "use-cases", record: T, locale: string): T {
  const texts = translatedTexts(kind, record.slug, locale);
  return texts ? withRecordTexts(record, texts) : record;
}
