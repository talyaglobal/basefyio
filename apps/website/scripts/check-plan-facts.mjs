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
 *
 * Enterprise is compared with its starting limits once the endpoint lists it; its price may be
 * the launch or the regular starting price. Launch pricing has its own endpoint. A plan named in `retiredPlans`
 * (kept for existing customers, not offered any more) may still be listed as public.
 */
import { readFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

const GIB = 1024 ** 3;
const gib = (b) => (b === null || b === undefined ? null : Number(b) / GIB);

const limitsOf = (p) => ({
  maxProjects: p.maxProjects,
  maxTeamMembers: p.maxTeamMembers,
  databaseGb: gib(p.maxDbSizeBytes),
  fileStorageGb: gib(p.maxStorageBytes),
  apiRequestsPerMonth: p.maxApiRequests,
  egressGbPerMonth: gib(p.maxBandwidthBytes),
  monthlyActiveUsers: p.maxMau,
});

/** The differences between the site's plan facts and a reading of the endpoint (a list of plans). */
export function comparePlans(site, live) {
  const diffs = [];
  for (const [key, want] of Object.entries(site.plans)) {
    const p = live.find((x) => x.name === key);
    if (!p) {
      diffs.push(`${key}: plan missing from the endpoint`);
      continue;
    }
    const got = {
      priceUsdPerMonth: p.priceMonthly / 100,
      ...limitsOf(p),
      prioritySupport: Boolean(p.features && p.features.prioritySupport),
    };
    for (const field of Object.keys(got)) {
      if (got[field] !== want[field]) diffs.push(`${key}.${field}: site has ${JSON.stringify(want[field])}, endpoint has ${JSON.stringify(got[field])}`);
    }
  }
  const ent = live.find((p) => p.name === "enterprise" && p.isPublic !== false);
  if (ent) {
    const got = limitsOf(ent);
    for (const [field, want] of Object.entries(site.enterprise.startingLimits)) {
      if (got[field] !== want) diffs.push(`enterprise.${field}: site has ${JSON.stringify(want)}, endpoint has ${JSON.stringify(got[field])}`);
    }
    const prices = [site.enterprise.startsAtUsdPerMonth, site.enterprise.regularStartsAtUsdPerMonth];
    if (!prices.includes(ent.priceMonthly / 100)) {
      diffs.push(`enterprise.priceUsdPerMonth: site has ${prices.join(" or ")}, endpoint has ${ent.priceMonthly / 100}`);
    }
  }
  const known = [...Object.keys(site.plans), "enterprise"];
  const retired = (site.retiredPlans && site.retiredPlans.names) || [];
  for (const p of live) {
    if (p.isPublic !== false && !known.includes(p.name) && !retired.includes(p.name)) {
      diffs.push(`${p.name}: public plan on the endpoint but not on the site`);
    }
  }
  return diffs;
}

async function main() {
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

  const diffs = comparePlans(site, live);
  if (diffs.length) {
    console.error(`Plan numbers differ from ${site.source}:\n  - ${diffs.join("\n  - ")}\nUpdate src/lib/content/plan-facts.json (and readAt).`);
    process.exit(1);
  }
  console.log(`Plan numbers match ${site.source} (site data read ${site.readAt}).`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
