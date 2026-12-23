import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createTranslator } from "next-intl";
import { aboutPlanArgs } from "./about-plan-args.ts";

const read = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));

test("the prices of /about follow the reader's language", () => {
  assert.deepEqual(["tr", "de", "ja"].map((l) => aboutPlanArgs(read("./content/plan-facts.json"), l).paid.enterprisePrice), ["$450", "450\u00a0$", "$450"]);
});

test("the plan rows of /about state the numbers of plan-facts", () => {
  const args = aboutPlanArgs(read("./content/plan-facts.json"), "en");
  const t = createTranslator({ locale: "en", messages: read("../../messages/en/about.json"), namespace: "facts.values" as never }) as unknown as (
    key: string,
    values: Record<string, string | number>,
  ) => string;
  assert.equal(t("freePlan", args.free), "$0, 2 projects, 1 GB database, 1 GB file storage (limits apply per organization)");
  assert.equal(
    t("paidPlans", args.paid),
    "Pro $20 per month (launch price; the regular price of $45 per month applies when launch pricing ends); Enterprise starting at $450 per month (launch price; regular starting price $600 per month)",
  );
});
