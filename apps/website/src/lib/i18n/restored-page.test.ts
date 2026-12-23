import { test } from "node:test";
import assert from "node:assert/strict";
import { mustReloadRestored, type PageArrival, type RestoredPage } from "./restored-page.ts";

/** A Turkish page, English chosen since. */
const page: RestoredPage = { chosen: "en", enabled: ["en", "tr"], shown: "tr", source: "accept-language" };
const RESTORED: PageArrival[] = [{ persisted: true }, { navigationType: "back_forward" }];

test("a page from history in the language the reader has left is loaded again", () => {
  for (const arrival of RESTORED) for (const source of ["cookie", "accept-language", "time-zone", "default"]) {
    assert.equal(mustReloadRestored(arrival, { ...page, source }), true, JSON.stringify([arrival, source]));
  }
});

test("a page from history stays when there is nothing to change", () => {
  const rows: Array<[string, Partial<RestoredPage>]> = [
    ["the languages are equal", { chosen: "tr" }],
    ["nothing was chosen", { chosen: undefined }],
    ["the chosen language is switched off", { chosen: "de" }],
    ["the page has one language", { shown: "en", chosen: "tr", source: "none" }],
    ["no source on <html>", { source: null }],
  ];
  for (const arrival of RESTORED) for (const [name, over] of rows) assert.equal(mustReloadRestored(arrival, { ...page, ...over }), false, name);
});

test("no loop: the document after a reload never asks for another, whatever the server answered", () => {
  const arrivals: PageArrival[] = [{ navigationType: "reload" }, { navigationType: "navigate" }, { navigationType: "prerender" }, { navigationType: undefined }, { persisted: false }];
  const LANGUAGES = ["en", "tr", "de"];
  for (const arrival of arrivals) for (const chosen of [...LANGUAGES, undefined]) for (const shown of LANGUAGES) for (const source of ["cookie", "default", "none", null]) {
    assert.equal(mustReloadRestored(arrival, { chosen, shown, source, enabled: ["en", "tr"] }), false);
  }
});
