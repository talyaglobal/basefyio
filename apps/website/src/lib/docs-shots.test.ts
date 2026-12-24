import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { DOC_SHOT_SLUGS, docShotFor } from "./docs/shots.ts";

const ROOT = process.cwd();
const locales = readdirSync(join(ROOT, "messages"), { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith(".")).map((d) => d.name);

test("every picture belongs to a documentation page that exists", () => {
  for (const slug of DOC_SHOT_SLUGS) assert.ok(existsSync(join(ROOT, "content/docs", `${slug}.mdx`)), slug);
  assert.equal(docShotFor("errors"), undefined);
  assert.equal(docShotFor("toString"), undefined);
});

test("every picture has a file and a description in every language", () => {
  assert.equal(locales.length, 12);
  for (const locale of locales) {
    for (const slug of DOC_SHOT_SLUGS) {
      const { shot, alt } = docShotFor(slug)!;
      const folder = join(ROOT, "public/shots", locale === "en" ? "" : locale);
      for (const theme of ["light", "dark"]) assert.ok(existsSync(join(folder, `${shot}-${theme}.webp`)), `${locale} ${shot} ${theme}`);
      const [namespace, ...path] = alt.split(".");
      const messages = JSON.parse(readFileSync(join(ROOT, "messages", locale, `${namespace}.json`), "utf8"));
      const text = path.reduce((node, key) => node?.[key], messages);
      assert.equal(typeof text, "string", `${locale} ${alt}`);
    }
  }
});
