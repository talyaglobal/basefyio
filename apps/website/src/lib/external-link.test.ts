import assert from "node:assert/strict";
import { test } from "node:test";
import { externalLinkProps, isExternalHref } from "./external-link.ts";

test("other sites are external", () => {
  assert.equal(isExternalHref("https://github.com/talyaglobal/basefyio"), true);
  assert.deepEqual(externalLinkProps("https://example.com/x"), { target: "_blank", rel: "noopener noreferrer" });
});

test("our own hosts, paths, anchors and mail open in place", () => {
  for (const h of ["https://basefyio.com/pricing", "https://docs.basefyio.com/x", "https://app.basefyio.com", "/pricing", "#top", "mailto:a@b.c", "http://localhost:3002/x"]) {
    assert.equal(isExternalHref(h), false, h);
    assert.deepEqual(externalLinkProps(h), {});
  }
  assert.equal(isExternalHref("https://evilbasefyio.com"), true);
});
