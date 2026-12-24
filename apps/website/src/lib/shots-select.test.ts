import assert from "node:assert/strict";
import test from "node:test";
import { selectShot, type ShotEntry, type ShotManifest } from "./shots-select.ts";

const entry = (name: string, theme: string, dir = ""): ShotEntry => ({
  name,
  theme,
  file: `${dir}${name}-${theme}.webp`,
  width: 2208,
  height: 1012,
  capturedAt: "2026-12-16T09:00:00.000Z",
  platformVersion: "5.7.35",
});
const manifest: ShotManifest = {
  shots: [entry("sql", "light"), entry("sql", "dark"), entry("auth", "light"), entry("auth", "dark")],
  localized: { tr: [entry("sql", "light", "tr/"), entry("sql", "dark", "tr/"), entry("auth", "light", "tr/")] },
};

test("the visitor's language when it was captured", () => {
  const shot = selectShot(manifest, "sql", "tr");
  assert.equal(shot.light.file, "tr/sql-light.webp");
  assert.equal(shot.dark.file, "tr/sql-dark.webp");
});

test("English for a language without a capture, and for English itself", () => {
  assert.equal(selectShot(manifest, "sql", "de").light.file, "sql-light.webp");
  assert.equal(selectShot(manifest, "sql", "en").dark.file, "sql-dark.webp");
  assert.equal(selectShot({ shots: manifest.shots }, "sql", "tr").light.file, "sql-light.webp");
});

test("English for both themes when the language has only one of them", () => {
  const shot = selectShot(manifest, "auth", "tr");
  assert.equal(shot.light.file, "auth-light.webp");
  assert.equal(shot.dark.file, "auth-dark.webp");
});

test("a shot that was never captured is an error", () => {
  assert.throws(() => selectShot(manifest, "rest", "en"), /no rest/);
});
