import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createTranslator } from "next-intl";

const messages = JSON.parse(readFileSync(new URL("../../messages/en/ui.json", import.meta.url), "utf8"));

// The visible words are "Copy failed"; what follows is read by screen readers only.
test("the failed state of a copy button names what was not copied", () => {
  const copy = createTranslator({ locale: "en", messages, namespace: "copy" });
  const name = copy.markup("failed", { subject: "SQL", hidden: (words) => `<span>${words}</span>` });
  assert.equal(name, "Copy failed<span>: SQL</span>");

  const pill = createTranslator({ locale: "en", messages, namespace: "commandPill" });
  assert.equal(pill("failedCommand", { command: "npm i" }), "Copy failed: the command npm i");
  assert.equal(pill("failed"), "Copy failed");
});
