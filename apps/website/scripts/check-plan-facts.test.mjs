// Run: npm test. plans:check against mocked readings of GET /api/billing/plans.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { comparePlans } from "./check-plan-facts.mjs";

const GIB = 1024 ** 3;
const site = JSON.parse(await readFile(new URL("../src/lib/content/plan-facts.json", import.meta.url), "utf8"));

/** The endpoint's shape for a plan of plan-facts.json. */
function asEndpoint(name, f, extra = {}) {
  return {
    name,
    isPublic: true,
    priceMonthly: f.priceUsdPerMonth * 100,
    maxProjects: f.maxProjects,
    maxTeamMembers: f.maxTeamMembers,
    maxDbSizeBytes: String(f.databaseGb * GIB),
    maxStorageBytes: String(f.fileStorageGb * GIB),
    maxApiRequests: f.apiRequestsPerMonth,
    maxBandwidthBytes: String(f.egressGbPerMonth * GIB),
    maxMau: f.monthlyActiveUsers,
    features: f.prioritySupport ? { prioritySupport: true } : null,
    ...extra,
  };
}
const offered = () => Object.entries(site.plans).map(([k, f]) => asEndpoint(k, f));
const business = { name: "business", isPublic: true, priceMonthly: 10000, maxProjects: 100 };

test("the site offers Free and Pro only, Pro at $20", () => {
  assert.deepEqual(Object.keys(site.plans), ["free", "pro"]);
  assert.equal(site.plans.pro.priceUsdPerMonth, 20);
});

test("passes once Business is hidden from the endpoint", () => {
  assert.deepEqual(comparePlans(site, offered()), []);
});

test("passes while the endpoint still lists the retired Business plan as public", () => {
  assert.deepEqual(comparePlans(site, [...offered(), business]), []);
});

test("an unknown public plan is still reported", () => {
  assert.deepEqual(comparePlans(site, [...offered(), { name: "team", isPublic: true }]), ["team: public plan on the endpoint but not on the site"]);
});

test("a changed number is reported", () => {
  const live = offered().map((p) => (p.name === "pro" ? { ...p, priceMonthly: 4500 } : p));
  assert.deepEqual(comparePlans(site, live), ["pro.priceUsdPerMonth: site has 20, endpoint has 45"]);
});
