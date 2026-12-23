import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createTranslator } from "next-intl";
import { byState, dayTitle, durationLabel, impactText, incidentStatus, knownState, updateStatus } from "../../app/status/words.ts";

/** The status page picks its words by the codes the API sends; read them through the English catalog. */
const messages = JSON.parse(readFileSync(new URL("../../../messages/en/status.json", import.meta.url), "utf8"));
const t = createTranslator({ locale: "en", messages, onError: (e) => assert.fail(e.message) }) as unknown as Parameters<typeof dayTitle>[1];

test("incident codes read as words, and a code the page does not know never reads as a message key", () => {
  assert.equal(incidentStatus("INVESTIGATING", t), "Investigating");
  assert.equal(updateStatus("MONITORING", t), "monitoring");
  assert.equal(impactText("CRITICAL", t), "critical impact");
  assert.equal(incidentStatus("SCHEDULED", t), "Scheduled");
  assert.equal(updateStatus("WAITING", t), "waiting");
  assert.equal(impactText("SEVERE", t), "severe impact");
});

test("every state has a badge word and a headline", () => {
  assert.deepEqual(byState((s) => messages.state[s]), { operational: "Operational", degraded: "Degraded", down: "Down", unknown: "No data" });
  for (const overall of Object.values(byState((s) => messages.overall[s]))) assert.ok(overall.title && overall.text);
});

test("an overall state the page does not know reads as the neutral headline", () => {
  const headlines = byState((s) => messages.overall[s].title);
  for (const code of ["maintenance", "OPERATIONAL", "", "toString", "__proto__"]) assert.equal(headlines[knownState(code)], "No measurements yet", code);
  assert.equal(headlines[knownState(undefined as unknown as string)], "No measurements yet");
  assert.equal(headlines[knownState("down")], "Service disruption");
});

test("a component state the page does not know gets the neutral badge word", () => {
  const words = byState((s) => messages.state[s]);
  assert.equal(words[knownState("rebooting")], "No data");
  assert.equal(words[knownState("constructor")], "No data");
  for (const s of ["operational", "degraded", "down", "unknown"] as const) assert.equal(knownState(s), s);
});

test("a day's tooltip prints the figures as the API sends them", () => {
  const day = { day: "2026-12-22", availabilityPct: 99.95, downMinutes: 1, totalMinutes: 1440 };
  assert.equal(dayTitle(day, t, "en"), "2026-12-22: 99.95 % · 1 min down of 1440 observed");
  assert.equal(dayTitle(day, t, "tr"), "22.12.2026: 99,95 % · 1 min down of 1.440 observed");
  assert.equal(dayTitle(day, t, "ja"), "2026/12/22: 99.95 % · 1 min down of 1,440 observed");
  assert.equal(dayTitle({ ...day, availabilityPct: null }, t, "en"), "2026-12-22: no measurements");
  assert.equal(dayTitle({ ...day, future: true }, t, "en"), "2026-12-22: not yet");
});

test("an incident's duration", () => {
  const from = "2026-12-23T00:00:00Z";
  assert.equal(durationLabel(from, from, t, "en"), "1 min");
  assert.equal(durationLabel(from, "2026-12-23T02:00:00Z", t, "en"), "2 h");
  assert.equal(durationLabel(from, "2026-12-24T17:05:00Z", t, "en"), "41 h 5 min");
});
