import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createTranslator } from "next-intl";
import { describeFailure, type Words } from "../../components/careers/failures.ts";
import { EMPTY_VALUES, cvProblem, validateAll, waitParts } from "../../components/careers/form-model.ts";

/** The form's problems are keys and numbers; here they are read through the English catalog. */
const careers = JSON.parse(readFileSync(new URL("../../../messages/en/careers.json", import.meta.url), "utf8"));
const t = createTranslator({ locale: "en", messages: careers, namespace: "apply" as never }) as unknown as (
  key: string,
  values?: Record<string, string | number>,
) => string;
const say = (words: Words) => ("text" in words ? words.text : t(words.key, words.values));

const empty = { openApplication: true, cv: null, consent: false };

test("validation messages read as the API's sentences", () => {
  const errors = validateAll({ ...EMPTY_VALUES, availability: "a".repeat(201), note: "a".repeat(2001) }, empty);
  assert.equal(say(errors.fullName!), "Enter your full name.");
  assert.equal(say(errors.proudOf!), "Write at least 100 characters.");
  assert.equal(say(errors.availability!), "Use at most 200 characters.");
  // A number in a sentence has no digit grouping.
  assert.equal(say(errors.note!), "Use at most 2000 characters.");
  assert.equal(say(errors.cv!), "Attach your CV as a PDF or DOCX file.");
  assert.equal(say(cvProblem({ name: "cv.txt", size: 1 })!), "The CV must be a PDF or a Word (.docx) file.");
});

test("the wait of a 429, in each of its sentences", () => {
  const wait = (seconds: number) => say({ key: `failures.rate.${waitParts(seconds).key}`, values: waitParts(seconds).values });
  const sentence = (words: string) => `Please try again in about ${words}. Your answers are kept on this page and on this device.`;
  assert.equal(wait(0.2), sentence("1 second"));
  assert.equal(wait(89), sentence("89 seconds"));
  assert.equal(wait(90), sentence("2 minutes"));
  assert.equal(wait(5400), sentence("1 hour 30 minutes"));
  assert.equal(wait(5460), sentence("1 hour 31 minutes"));
  assert.equal(wait(7260), sentence("2 hours 1 minute"));
  assert.equal(wait(7200), sentence("2 hours"));
});

test("every failure has a heading and a sentence in the catalog; the server's own words pass through", () => {
  const replies: Array<[number, Record<string, unknown>]> = [
    [400, { code: "validation_failed" }], [400, { code: "captcha_failed" }], [400, { code: "invalid_upload" }],
    [413, {}], [415, {}], [409, {}], [429, {}], [404, { code: "careers_closed" }], [404, {}], [503, {}], [500, {}],
  ];
  const outcomes = [
    ...replies.map(([status, body]) => ({ kind: "response" as const, status, body })),
    { kind: "network" as const },
    { kind: "timeout" as const },
  ];
  for (const outcome of outcomes) {
    const f = describeFailure(outcome, "a@example.com");
    for (const text of [t(f.title), say(f.body), ...Object.values(f.fields).map(say)])
      assert.doesNotMatch(text, /^apply\.|[{}]/);
  }
  const sent = describeFailure({ kind: "response", status: 409, body: { message: "From the server {x}." } }, "");
  assert.equal(say(sent.body), "From the server {x}.");
});

test("the releases figure agrees with its number", () => {
  const facts = createTranslator({ locale: "en", messages: careers, namespace: "facts" as never }) as unknown as typeof t;
  assert.deepEqual([0, 1, 2].map((count) => `${count} ${facts("releases.unit", { count })}`), ["0 releases", "1 release", "2 releases"]);
});
