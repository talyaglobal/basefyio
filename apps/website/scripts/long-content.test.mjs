// The English side of the translated long content (docs/ops/i18n-guards.md, "Long content"): the exported records, the
// anchors translators are given, and the words that moved from code into the catalogs. Needs Node 22.15 or newer.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import "./ts-hooks.mjs";
import { outline, splitPage } from "../../../scripts/i18n/long-content.mjs";
import { recordFiles, staleRecords } from "./export-records.mjs";

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const json = (file) => JSON.parse(fs.readFileSync(path.join(APP, file), "utf8"));
const { recordTexts, withRecordTexts } = await import("../src/lib/content/record-text.ts");
const { PLAN_DATA } = await import("../src/lib/content/plan-facts.ts");

test("content/records holds the text of the records as they are (npm run records:export)", async () => {
  assert.deepEqual(staleRecords(await recordFiles()), []);
});

test("a translated record keeps its addresses, names and code", () => {
  const record = { slug: "x", name: "X", rows: [{ feature: "Backups", basefyio: "Yes", competitorSource: "https://x.dev" }], uses: ["auth"], install: "npm i x", faqs: [{ question: "Why?", answer: "So." }] };
  const texts = recordTexts(record);
  assert.deepEqual(Object.keys(texts), ["rows.0.feature", "rows.0.basefyio", "faqs.0.question", "faqs.0.answer"]);
  const translated = withRecordTexts(record, Object.fromEntries(Object.keys(texts).map((k) => [k, `[${k}]`])));
  assert.deepEqual(translated, {
    ...record,
    rows: [{ ...record.rows[0], feature: "[rows.0.feature]", basefyio: "[rows.0.basefyio]" }],
    faqs: [{ question: "[faqs.0.question]", answer: "[faqs.0.answer]" }],
  });
});

test("the anchors given to translators are those of the rendered English page", async () => {
  const [{ compile }, { default: remarkGfm }, { remarkDocs, rehypeToc }] = await Promise.all([import("@mdx-js/mdx"), import("remark-gfm"), import("../src/lib/docs/plugins.ts")]);
  for (const file of fs.readdirSync(path.join(APP, "content/docs")).filter((f) => f.endsWith(".mdx"))) {
    const { body } = splitPage(fs.readFileSync(path.join(APP, "content/docs", file), "utf8"));
    const toc = [];
    await compile(body.replace(/\{\{\w+\}\}/g, "https://example.com"), { remarkPlugins: [remarkGfm, remarkDocs], rehypePlugins: [[rehypeToc, { toc }]] });
    assert.deepEqual(outline(body).headings.filter((h) => h.level === 2 || h.level === 3).map((h) => h.id), toc.map((e) => e.id), file);
  }
});

test("every tab and group of the docs has its English name in the catalog", async () => {
  const { DOCS_TABS, treeKey } = await import("../src/lib/docs/tree.ts");
  const { tree } = json("messages/en/docs.json");
  const groups = DOCS_TABS.flatMap((t) => t.groups.map((g) => g.title));
  assert.deepEqual(groups.map((title) => tree.groups[treeKey(title)]), groups);
  assert.deepEqual(DOCS_TABS.map((t) => tree.tabs[treeKey(t.id)]), DOCS_TABS.map((t) => t.label));
  assert.equal(Object.keys(tree.groups).length, new Set(groups).size, "a name nobody shows");
});

test("the plan sentence and the plan table print the plan facts, in the reader's format", async () => {
  const [{ createTranslator }, { planLineArgs }, { planLimitRows }] = await Promise.all([import("next-intl"), import("../src/lib/about-plan-args.ts"), import("../src/lib/docs/plans.ts")]);
  const line = (locale) => createTranslator({ locale, messages: json("messages/en/content.json") })("planLine", planLineArgs(PLAN_DATA, locale));
  const { free, pro } = PLAN_DATA.plans;
  const n = (v) => v.toLocaleString("en-US");
  assert.equal(
    line("en"),
    `Free plan: $${free.priceUsdPerMonth}, ${free.maxProjects} projects, ${free.maxTeamMembers} team members, ${free.databaseGb} GB database, ${free.fileStorageGb} GB file storage, ${n(free.apiRequestsPerMonth)} API requests per month and ${n(free.monthlyActiveUsers)} monthly active users; limits apply per organization. Paid plans start at $${pro.priceUsdPerMonth} per month (Pro, launch price).`,
  );
  assert.ok(line("de").includes(free.apiRequestsPerMonth.toLocaleString("de")));
  const rows = planLimitRows(createTranslator({ locale: "en", messages: json("messages/en/docs.json"), namespace: "plans" }), "en");
  assert.equal(rows.find((r) => r[0] === "Monthly active users")[1], n(free.monthlyActiveUsers));
  assert.ok(rows.every((r) => r.length === 4 && r.every((cell) => cell && !/undefined|NaN|\{/.test(cell))));
});
