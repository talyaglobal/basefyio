#!/usr/bin/env node
/**
 * Release check: compares the plan numbers the website prints (src/lib/content/plan-facts.json,
 * the one source of truth behind plan-facts.ts) with the public plans endpoint.
 *
 *   npm run plans:check
 *
 * Exit 0: equal. Exit 1: they differ (a readable list is printed). Exit 2: the endpoint could
 * not be reached or returned something unusable. Run it before every release; if it fails,
 * update plan-facts.json (and its readAt date), never the copy that uses it.
 */
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const GIB = 1024 ** 3;
const file = fileURLToPath(new URL("../src/lib/content/plan-facts.json", import.meta.url));
const site = JSON.parse(await readFile(file, "utf8"));

let live;
try {
  const res = await fetch(site.source, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  live = await res.json();
  if (!Array.isArray(live)) throw new Error("response is not a list of plans");
} catch (err) {
  console.error(`plans:check could not read ${site.source}: ${err.message}`);
  process.exit(2);
}

const gib = (b) => (b === null || b === undefined ? null : Number(b) / GIB);
const diffs = [];
for (const [key, want] of Object.entries(site.plans)) {
  const p = live.find((x) => x.name === key);
  if (!p) {
    diffs.push(`${key}: plan missing from the endpoint`);
    continue;
  }
  const got = {
    priceUsdPerMonth: p.priceMonthly / 100,
    maxProjects: p.maxProjects,
    maxTeamMembers: p.maxTeamMembers,
    databaseGb: gib(p.maxDbSizeBytes),
    fileStorageGb: gib(p.maxStorageBytes),
    apiRequestsPerMonth: p.maxApiRequests,
    egressGbPerMonth: gib(p.maxBandwidthBytes),
    monthlyActiveUsers: p.maxMau,
    prioritySupport: Boolean(p.features && p.features.prioritySupport),
  };
  for (const field of Object.keys(got)) {
    if (got[field] !== want[field]) diffs.push(`${key}.${field}: site has ${JSON.stringify(want[field])}, endpoint has ${JSON.stringify(got[field])}`);
  }
}
const known = Object.keys(site.plans);
for (const p of live) if (p.isPublic !== false && !known.includes(p.name)) diffs.push(`${p.name}: public plan on the endpoint but not on the site`);

if (diffs.length) {
  console.error(`Plan numbers differ from ${site.source}:\n  - ${diffs.join("\n  - ")}\nUpdate src/lib/content/plan-facts.json (and readAt).`);
  process.exit(1);
}
console.log(`Plan numbers match ${site.source} (site data read ${site.readAt}).`);
