import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { mergeMessages, pickMessages, type Messages } from "./messages.ts";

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
