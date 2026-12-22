// Run: npm test (node --test; Node strips the types).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { offeredPlans } from "./offered-plans.ts";

const facts = JSON.parse(await readFile(new URL("./content/plan-facts.json", import.meta.url), "utf8"));
const plan = (name: string, priceMonthly: number, isPublic = true) => ({ name, priceMonthly, isPublic });

test("a public Enterprise plan gets no card of its own in the loop; Business stays out", () => {
  const live = [plan("enterprise", 45000), plan("business", 10000), plan("pro", 2000), plan("free", 0)];
  assert.deepEqual(offeredPlans(live, Object.keys(facts.plans)).map((p) => p.name), ["free", "pro"]);
});

test("a hidden plan is left out even when the site offers it", () => {
  assert.deepEqual(offeredPlans([plan("free", 0), plan("pro", 2000, false)], Object.keys(facts.plans)).map((p) => p.name), ["free"]);
});
