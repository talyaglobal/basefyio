import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { formatClock, formatDate, formatDateTime, formatDay } from "./dates.ts";

const AT = "2026-12-14T23:30:00Z";
const in4 = (f: (locale: string) => string) => ["en", "tr", "de", "ja"].map(f);

test("dates are written in the reader's language, in UTC; English keeps the order of each place", () => {
  assert.deepEqual(in4((l) => formatDate("2026-12-14", l)), ["December 14, 2026", "14 Aralık 2026", "14. Dezember 2026", "2026年12月14日"]);
  assert.deepEqual(in4((l) => formatDate(AT, l, "medium")), ["Dec 14, 2026", "14 Ara 2026", "14. Dez. 2026", "2026年12月14日"]);
  assert.deepEqual(in4((l) => formatDate(AT, l, "short")), ["14 Dec 2026", "14 Ara 2026", "14. Dez. 2026", "2026年12月14日"]);
  assert.deepEqual(in4((l) => formatDate("2026-12-01", l, "month")), ["December 2026", "Aralık 2026", "Dezember 2026", "2026年12月"]);
  assert.equal(formatDate("soon", "tr"), "soon");
});

test("a day in figures", () => {
  assert.deepEqual(in4((l) => formatDay(AT, l)), ["2026-12-14", "14.12.2026", "14.12.2026", "2026/12/14"]);
  assert.equal(formatDay("", "tr"), "");
});

test("a time names its zone", () => {
  assert.deepEqual(in4((l) => formatDateTime(AT, l)), ["14 Dec 2026, 23:30 UTC", "14 Ara 2026 23:30 UTC", "14.12.2026, 23:30 UTC", "2026/12/14 23:30 UTC"]);
});

test("the clock of the device", () => {
  const at = new Date(2026, 11, 14, 9, 5);
  assert.deepEqual(in4((l) => formatClock(at, l)), ["09:05", "09:05", "09:05", "09:05"]);
});

/**
 * Where English is chosen on purpose: the helpers themselves, and the English phrases of the plan facts,
 * which only llms.txt and the English bodies of the docs and the glossary show.
 */
const ENGLISH = ["lib/i18n/dates.ts", "lib/i18n/numbers.ts", "lib/content/plan-facts.ts"];

test("no other date or number on the site is fixed to English or to the server's language", () => {
  const src = fileURLToPath(new URL("../../", import.meta.url));
  const fixed = fs
    .readdirSync(src, { recursive: true, encoding: "utf8" })
    .filter((f) => /\.tsx?$/.test(f) && !/\.test\.ts$/.test(f))
    .filter((f) => /["'`]en-(?:US|GB)["'`]|\.toLocale(?:Date|Time)?String\(\s*(?:\)|undefined|\[\])|(?:Date|Number)Format\(\s*(?:["'`]|undefined|\[\])/.test(fs.readFileSync(`${src}${f}`, "utf8")));
  assert.deepEqual(fixed.sort(), [...ENGLISH].sort());
});
