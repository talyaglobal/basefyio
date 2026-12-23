import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { formatDate } from "./dates.ts";

test("dates are written in the reader's language, in UTC", () => {
  assert.equal(formatDate("2026-12-14", "en"), "December 14, 2026");
  assert.equal(formatDate("2026-12-14T23:30:00Z", "en", "medium"), "Dec 14, 2026");
  assert.equal(formatDate("2026-12-14", "tr"), "14 Aralık 2026");
  assert.equal(formatDate("soon", "tr"), "soon");
});

/** Still fixed to English: the status page and the posting pages are not extracted yet. Only ever shorter. */
const KNOWN = ["app/status/page.tsx", "components/careers/apply-form.tsx", "components/careers/posting.ts"];

test("no other date on the site is fixed to English", () => {
  const src = fileURLToPath(new URL("../../", import.meta.url));
  const fixed = fs
    .readdirSync(src, { recursive: true, encoding: "utf8" })
    .filter((f) => /\.tsx?$/.test(f) && !/\.test\.ts$/.test(f))
    // A number formatted with "en-US" is not a date: those calls have one argument.
    .filter((f) => /toLocale(?:Date|Time)?String\(\s*["']en-\w+["'],|DateTimeFormat\(\s*["']en/.test(fs.readFileSync(`${src}${f}`, "utf8")));
  assert.deepEqual(fixed.filter((f) => !KNOWN.includes(f)), []);
});
