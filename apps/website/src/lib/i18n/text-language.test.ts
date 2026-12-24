import { test } from "node:test";
import assert from "node:assert/strict";
import { englishText, frameText } from "./text-language.ts";

test("an English page carries no language marks", () => {
  assert.deepEqual(englishText("en"), {});
  assert.deepEqual(frameText("en"), {});
});

test("English text is marked as English, the site's own words as the reader's language", () => {
  assert.deepEqual(englishText("tr"), { lang: "en", dir: "ltr" });
  assert.deepEqual(englishText("ar"), { lang: "en", dir: "ltr" });
  assert.deepEqual(frameText("tr"), { lang: "tr", dir: "ltr" });
  assert.deepEqual(frameText("ar"), { lang: "ar", dir: "rtl" });
});
