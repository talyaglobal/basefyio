import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { pageAddresses } from "./alternates.ts";
import { contentLocaleOf } from "./translations.ts";

/**
 * The rule (docs/ops/i18n-guards.md, "English-only bodies"): while a page's body has no translation,
 * its <head> and its JSON-LD are the English source, as its canonical is the English address. Once it
 * has one, they follow the reader. One page of every template family.
 */
const app = (file: string) => new URL(`../../app/${file}`, import.meta.url);
const FAMILIES: { page: string; file: string }[] = [
  { page: "/blog/a-post", file: "blog/[slug]/page.tsx" },
  { page: "/changelog/a-release", file: "changelog/[slug]/page.tsx" },
  { page: "/docs", file: "docs/[[...slug]]/page.tsx" },
  { page: "/docs/auth", file: "docs/[[...slug]]/page.tsx" },
  { page: "/careers/a-role", file: "careers/[slug]/page.tsx" },
  { page: "/careers/a-role/apply", file: "careers/[slug]/apply/page.tsx" },
  { page: "/compare/a-product", file: "compare/[slug]/page.tsx" },
  { page: "/guides/a-guide", file: "guides/[slug]/page.tsx" },
  { page: "/guides/best-backend-database-for-startups", file: "guides/best-backend-database-for-startups/page.tsx" },
  { page: "/integrations/a-tool", file: "integrations/[slug]/page.tsx" },
  { page: "/learn/a-term", file: "learn/[slug]/page.tsx" },
  { page: "/use-cases/a-case", file: "use-cases/[slug]/page.tsx" },
];

/** The body of generateMetadata() without its "no such page" branch, which has no body and is noindex. */
function metadataSource(file: string): string {
  const source = fs.readFileSync(app(file), "utf8");
  const start = source.indexOf("generateMetadata");
  return start < 0 ? "" : source.slice(start, source.indexOf("\n}", start)).replace(/\n {2}if \((?:!|release\.state === "missing")[^\n]*\{\n[\s\S]*?\n {2}\}/g, "");
}

for (const { page, file } of FAMILIES) {
  const none = () => false;
  test(`head of ${page}: English without a translation, the reader's language with one`, () => {
    assert.equal(contentLocaleOf(page, "tr", none), "en");
    assert.equal(contentLocaleOf(page, "tr", () => true), "tr");
    assert.equal(contentLocaleOf(page, "en"), "en");
    // The canonical and og:locale say the same.
    const input = { url: `https://basefyio.com${page}`, path: page, locale: "tr", enabled: ["en", "tr"] };
    assert.deepEqual(pageAddresses({ ...input, has: none }), { canonical: input.url, contentLocale: "en" });
    assert.equal(pageAddresses({ ...input, has: () => true }).contentLocale, "tr");
    // Catalog text in the head comes from getHeadTranslations(), which applies the rule.
    assert.doesNotMatch(metadataSource(file), /\bgetTranslations\(/, file);
  });
}

test("a page that is translated through the catalogs has a head in the reader's language", () => {
  for (const page of ["/", "/pricing", "/enterprise", "/about", "/careers", "/blog", "/changelog", "/compare", "/guides", "/integrations", "/learn", "/use-cases", "/status"]) {
    assert.equal(contentLocaleOf(page, "tr"), "tr", page);
  }
});
