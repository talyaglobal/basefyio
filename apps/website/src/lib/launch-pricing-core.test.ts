// Run: npm test (node --test; Node strips the types).
import { test } from "node:test";
import assert from "node:assert/strict";
import { costSentence, isLaunchActive, launchView, mergeLaunchPricing, type LaunchPricing } from "./launch-pricing-core.ts";

const FALLBACK: LaunchPricing = {
  endsAt: "2027-06-30T23:59:59.000Z",
  proRegularUsd: 45,
  enterpriseLaunchFromUsd: 450,
  enterpriseRegularFromUsd: 600,
};
const BEFORE = new Date("2027-01-15T12:00:00Z");
const AFTER = new Date("2027-07-01T00:00:00Z");

test("before the end date: launch label, end date and regular prices", () => {
  const v = launchView(FALLBACK, BEFORE);
  assert.equal(v.active, true);
  assert.equal(v.endsOn, "30 June 2027");
  assert.equal(v.enterpriseFromUsd, 450);
  assert.equal(v.enterpriseRegularFromUsd, 600);
  const s = costSentence(v, "Free $0", 20);
  assert.match(s, /Pro \$20 per month, the launch price until 30 June 2027; after that the regular price of \$45 per month applies/);
  assert.match(s, /Enterprise from \$450 per month, the launch price until 30 June 2027 \(regular price from \$600 per month\)/);
});

test("after the end date: no label, only what is charged today", () => {
  const v = launchView(FALLBACK, AFTER);
  assert.equal(v.active, false);
  assert.equal(v.endsOn, null);
  assert.equal(v.enterpriseFromUsd, 600);
  const s = costSentence(v, "Free $0", 45);
  assert.doesNotMatch(s, /launch/i);
  assert.match(s, /Pro \$45 per month/);
  assert.match(s, /Enterprise from \$600 per month/);
});

test("one second past the end is over; the end itself is exclusive", () => {
  assert.equal(isLaunchActive(FALLBACK, new Date("2027-06-30T23:59:58Z")), true);
  assert.equal(isLaunchActive(FALLBACK, new Date("2027-06-30T23:59:59Z")), false);
});

test("a null end date means no launch pricing", () => {
  const v = launchView({ ...FALLBACK, endsAt: null }, BEFORE);
  assert.equal(v.active, false);
  assert.equal(v.enterpriseFromUsd, 600);
});

test("the live answer wins field by field; malformed fields keep the fallback", () => {
  const merged = mergeLaunchPricing(FALLBACK, {
    endsAt: "2027-03-31T23:59:59Z",
    proRegularUsd: 0,
    enterpriseLaunchFromUsd: 500,
    enterpriseRegularFromUsd: "700",
  });
  assert.deepEqual(merged, { endsAt: "2027-03-31T23:59:59Z", proRegularUsd: 45, enterpriseLaunchFromUsd: 500, enterpriseRegularFromUsd: 600 });
  assert.equal(mergeLaunchPricing(FALLBACK, { endsAt: null }).endsAt, null);
  assert.equal(mergeLaunchPricing(FALLBACK, { endsAt: "soon" }).endsAt, FALLBACK.endsAt);
  assert.deepEqual(mergeLaunchPricing(FALLBACK, null), FALLBACK);
});
