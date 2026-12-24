import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createTranslator } from "next-intl";
import { projectLimitQuote } from "./service-quote.ts";

const read = (path: string) => JSON.parse(readFileSync(new URL(`../../../messages/${path}.json`, import.meta.url), "utf8"));
type T = ((key: string, values: Record<string, string | number>) => string) & {
  markup: (key: string, values: Record<string, unknown>) => string;
};
const translator = (locale: string, file: string, namespace?: string) =>
  createTranslator({ locale, messages: read(`${locale}/${file}`), namespace: namespace as never }) as unknown as T;
const service = translator("en", "service") as unknown as Parameters<typeof projectLimitQuote>[0];
const sentence = (projects: string) => `You have reached the maximum of ${projects} on the Free plan. Please upgrade to create more projects.`;

test("the quoted limit message follows English plural rules", () => {
  assert.equal(projectLimitQuote(service, 1), sentence("1 project"));
  assert.equal(projectLimitQuote(service, 2), sentence("2 projects"));
  assert.equal(projectLimitQuote(service, 21), sentence("21 projects"));
});

test("a Russian and a Japanese page quote the English sentence", () => {
  for (const locale of ["ru", "ja"])
    for (const [count, projects] of [[1, "1 project"], [21, "21 projects"]] as const) {
      const page = translator(locale, "pricing", "reach").markup("addExample", {
        status: "402",
        example: projectLimitQuote(service, count),
        code: (words: string) => words,
      });
      assert.ok(page.includes(sentence(projects)), page);
    }
});
