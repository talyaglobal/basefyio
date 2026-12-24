import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createTranslator } from "next-intl";

const messages = JSON.parse(readFileSync(new URL("../../messages/en/ui.json", import.meta.url), "utf8"));

test("the size of a chosen file is singular for one byte", () => {
  const t = createTranslator({ locale: "en", messages, namespace: "fileDrop" });
  const size = (n: number) => t("bytes", { count: n, size: String(n) });
  assert.deepEqual([0, 1, 2, 812].map(size), ["0 bytes", "1 byte", "2 bytes", "812 bytes"]);
});
