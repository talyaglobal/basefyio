import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { mergeMessages, oncePerLocale, pickMessages, type Messages } from "./messages.ts";

const catalog = (name: string): Messages =>
  JSON.parse(fs.readFileSync(new URL(`../../../messages/en/${name}.json`, import.meta.url), "utf8"));

test("pickMessages: a namespace, a group, and two groups of one namespace", () => {
  const all: Messages = { ui: { copy: { a: "A" }, tabs: { b: "B" }, one: "1" }, shell: { c: "C" } };
  assert.deepEqual(pickMessages(all, []), {});
  assert.deepEqual(pickMessages(all, ["shell"]), { shell: { c: "C" } });
  assert.deepEqual(pickMessages(all, ["ui.copy"]), { ui: { copy: { a: "A" } } });
  assert.deepEqual(pickMessages(all, ["ui.copy", "ui.one", "shell"]), { ui: { copy: { a: "A" }, one: "1" }, shell: { c: "C" } });
  assert.deepEqual(all.ui, { copy: { a: "A" }, tabs: { b: "B" }, one: "1" }, "the catalog is not changed");
});

test("pickMessages: a path that does not exist throws", () => {
  assert.throws(() => pickMessages({ ui: { a: "A" } }, ["ui.b"]), /"ui\.b"/);
  assert.throws(() => pickMessages({ ui: { a: "A" } }, ["ui.a.b"]), /"ui\.a\.b"/);
});

test("errors.screen is plain text: the error screens show it without the formatter", () => {
  const screen = catalog("errors").screen as Messages;
  for (const [key, text] of Object.entries(screen)) {
    assert.equal(typeof text, "string", key);
    assert.doesNotMatch(text as string, /[{}<>]|''/, key);
  }
  assert.equal(mergeMessages(screen, { retry: "Tekrar dene", title: "" }).title, screen.title);
});

test("oncePerLocale: one load per language, shared by concurrent requests", async () => {
  const loads: string[] = [];
  const messagesOf = oncePerLocale(async (locale) => (loads.push(locale), { ui: { a: locale } }), true);
  const [first, second, turkish] = await Promise.all([messagesOf("en"), messagesOf("en"), messagesOf("tr")]);
  assert.equal(first, second);
  assert.equal(await messagesOf("tr"), turkish);
  assert.deepEqual(turkish, { ui: { a: "tr" } });
  assert.deepEqual(loads, ["en", "tr"]);
});

test("oncePerLocale: the shared catalog cannot be written to, and what pickMessages hands on can", async () => {
  const shared = await oncePerLocale(async () => ({ ui: { copy: { a: "A" } } }), true)("en");
  assert.throws(() => { (shared.ui as Messages).copy = "B"; }, TypeError);
  assert.throws(() => { ((shared.ui as Messages).copy as Messages).a = "B"; }, TypeError);
  const picked = pickMessages(shared, ["ui.copy"]);
  ((picked.ui as Messages).copy as Messages).a = "B";
  assert.deepEqual(shared, { ui: { copy: { a: "A" } } });
});

test("oncePerLocale: development loads every time, and a failed load is tried again", async () => {
  let loads = 0;
  const load = async () => { if (++loads === 1) throw new Error("no file"); return {}; };
  const kept = oncePerLocale(load, true);
  await assert.rejects(kept("en"));
  await kept("en");
  await kept("en");
  assert.equal(loads, 2);
  const fresh = oncePerLocale(load, false);
  await fresh("en");
  await fresh("en");
  assert.equal(loads, 4);
});
