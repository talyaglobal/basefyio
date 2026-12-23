import assert from "node:assert/strict";
import { test } from "node:test";
import { docsPageSlug, safeQuery, trackEvent } from "./analytics-events.ts";

test("safeQuery keeps plain words, lower-cased and cut to 64 characters", () => {
  assert.equal(safeQuery("  Rate   Limit "), "rate limit");
  assert.equal(safeQuery("word ".repeat(30))?.length, 64);
});

test("safeQuery refuses anything that looks personal or secret", () => {
  for (const q of ["ada@example.com", "https://example.com/x", "call 5551234567", "bf_service_abcdef", "eyJhbGciOiJIUzI1NiJ9", "abcdefghijklmnopqrstuvwxyz0123", "a"]) {
    assert.equal(safeQuery(q), null, q);
  }
});

test("docsPageSlug reads both the docs host and the apex path", () => {
  assert.equal(docsPageSlug("/api"), "api");
  assert.equal(docsPageSlug("/docs/api"), "api");
  assert.equal(docsPageSlug("/docs"), "index");
  assert.equal(docsPageSlug("/"), "index");
});

test("docsPageSlug leaves out the language prefix, so a page counts once whatever language it is read in", () => {
  assert.equal(docsPageSlug("/tr/api"), "api");
  assert.equal(docsPageSlug("/tr/docs/api"), "api");
  assert.equal(docsPageSlug("/tr"), "index");
});

test("trackEvent does nothing without the analytics scripts, and does not throw", () => {
  assert.doesNotThrow(() => trackEvent("docs_page_copy", { page: "api" }));
});

/** What gtag and datafast receive for one event on a page in Turkish. */
function sentFor(name: string, given: Record<string, string | number>): unknown[] {
  const sent: unknown[] = [];
  const g = globalThis as unknown as { window?: unknown; document?: unknown };
  g.window = { gtag: (...args: unknown[]) => sent.push(args), datafast: (...args: unknown[]) => sent.push(args) };
  g.document = { documentElement: { lang: "tr" } };
  try {
    trackEvent(name, given);
  } finally {
    delete g.window;
    delete g.document;
  }
  return sent;
}

test("trackEvent names the language the page is shown in, whatever the address says", () => {
  // "language" is taken: it is the language of the copied code.
  const params = { page: "api", language: "bash", page_language: "tr" };
  assert.deepEqual(sentFor("docs_code_copy", { page: "api", language: "bash" }), [["event", "docs_code_copy", params], ["docs_code_copy", params]]);
});

test("trackEvent: the page language takes a free place, never one of the caller's ten", () => {
  const given = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`p${i}`, i]));
  const received = (n: number) => sentFor("x", given(n))[1] as [string, object];
  assert.deepEqual(received(9)[1], { ...given(9), page_language: "tr" });
  assert.deepEqual(received(10)[1], given(10));
  assert.deepEqual(received(11)[1], given(10));
});
