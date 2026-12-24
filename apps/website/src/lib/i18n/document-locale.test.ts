import { test } from "node:test";
import assert from "node:assert/strict";
import { documentLocale } from "./document-locale.ts";

const on = (lang: string, cookie = "") => {
  (globalThis as { document?: unknown }).document = { documentElement: { lang }, cookie };
  try {
    return documentLocale();
  } finally {
    delete (globalThis as { document?: unknown }).document;
  }
};

test("documentLocale: the page, then the cookie, then English", () => {
  assert.deepEqual(documentLocale(), { lang: "en", dir: "ltr" }, "no document");
  assert.deepEqual(on("tr", "bf_locale=de"), { lang: "tr", dir: "ltr" });
  assert.deepEqual(on("ar"), { lang: "ar", dir: "rtl" });
  assert.deepEqual(on("", "a=1; bf_locale=de"), { lang: "de", dir: "ltr" });
  assert.deepEqual(on("xx", "bf_locale=xx"), { lang: "en", dir: "ltr" });
});
