// Tests for the judging half of scripts/i18n-sweep.mjs; the browser half is not started.
import assert from "node:assert/strict";
import { test } from "node:test";
import { judge, judgeHead, plainWords } from "./i18n-sweep.mjs";

const text = (text, lang = "en-XA", extra = {}) => ({ kind: "text", at: "p", text, lang, code: false, in: [], ...extra });
const problems = (...texts) => judge(texts).map((f) => f.problem);

test("names, code, addresses, dates and upstream data are not English words", () => {
  for (const t of ["basefyio", "PostgreSQL 17", "/docs/auth", "hello@basefyio.com", "app.basefyio.com", "December 14, 2026", "14 Dec 2026", "⟦Anything upstream⟧", "2 GB", "[Þŕîçîñĝ ·]"]) {
    assert.deepEqual(plainWords(t), [], t);
  }
  assert.deepEqual(plainWords("Pricing for basefyio"), ["Pricing", "for"]);
});

test("plain English is found, except in code and where it is marked as English", () => {
  assert.deepEqual(problems(text("Read more")), ["plain English"]);
  assert.deepEqual(problems(text("Read more", "en")), []);
  assert.deepEqual(problems(text("select id from todos", "en-XA", { code: true })), []);
  assert.deepEqual(problems(text("[Ŕéåð ɱöŕé]")), []);
});

test("a translated string never sits in lang=en", () => {
  assert.deepEqual(problems(text("[Ŕéåð ɱöŕé]", "en")), ["translated text marked as English"]);
});

test("an English value in a translated sentence is found, unless it is the title of an English page", () => {
  const sentence = text("[Ŕéåð ɱöŕé åƀöûţ Row level security]");
  assert.deepEqual(problems(sentence), ["English value in a translated sentence"]);
  assert.deepEqual(judge([sentence], new Set(["Row level security"])), []);
});

test("the head follows the body", () => {
  const head = (title, notices, schema = {}) => ({ meta: [{ name: "title", text: title }], jsonLd: [JSON.stringify(schema)], notices });
  const found = (...args) => judgeHead(...args).map((f) => f.problem);
  assert.deepEqual(found("/docs/auth", head("Auth", 1)), []);
  assert.deepEqual(found("/docs/auth", head("[Åûţĥ þåĝé]", 1)), ["translated head on a page with an English body"]);
  assert.deepEqual(found("/docs/auth", head("Auth", 0)), ["no English-only notice"]);
  assert.deepEqual(found("/compare/a-product", head("Compare", 0)), ["no English-only notice"]);
  assert.deepEqual(found("/terms", head("[Ţéŕɱš]", 0)), [], "a long page from the catalogs is translated");
  assert.deepEqual(found("/terms", head("Terms", 0)), ["plain English in the head"]);
  assert.deepEqual(found("/pricing", head("[Þŕîçîñĝ þåĝé]", 0)), []);
  assert.deepEqual(found("/careers/a-role/apply", head("Apply", 0)), [], "the apply page carries no notice");
  assert.deepEqual(found("/careers/a-role/apply", head("Apply", 1)), ["English-only notice on a page that needs none"]);
  assert.deepEqual(found("/pricing", head("Pricing", 1, { name: "Pricing page" })), ["plain English in the head", "plain English in the head", "English-only notice on a translated page"]);
});
