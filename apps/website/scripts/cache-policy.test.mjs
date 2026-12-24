// The cache policy of the pages. One address serves every language (ADDRESS_MODE in src/lib/i18n/href.ts),
// and Next.js overwrites the middleware's `Vary: Accept-Language, Cookie` on rendered pages. So this
// header alone keeps a shared cache from giving one reader the page of another reader's language.
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// next-intl looks for src/i18n/request.ts from the working directory.
process.chdir(APP);
const { default: config } = await import("../next.config.mjs");
// The matcher Next.js itself compiles these sources with.
const { getPathMatch } = createRequire(path.join(APP, "package.json"))("next/dist/shared/lib/router/utils/path-match");
const rules = (await config.headers()).map((rule) => ({ ...rule, match: getPathMatch(rule.source, { strict: true }) }));

/** The Cache-Control the config gives an address: the last matching rule wins. */
function cacheControl(address) {
  const values = rules
    .filter((rule) => !rule.has && !rule.missing && rule.match(address))
    .flatMap((rule) => rule.headers.filter((h) => h.key.toLowerCase() === "cache-control").map((h) => h.value));
  return values.at(-1);
}

/** An address of every page.tsx: "/pricing", "/blog/x", "/docs" and "/docs/x". */
function pages(dir = path.join(APP, "src/app"), route = "") {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isFile()) return entry.name === "page.tsx" ? [route || "/"] : [];
    if (/^[_@]/.test(entry.name)) return [];
    const child = path.join(dir, entry.name);
    if (/^\(.*\)$/.test(entry.name)) return pages(child, route);
    if (/^\[\[\.\.\..*\]\]$/.test(entry.name)) return [...pages(child, route), ...pages(child, `${route}/x`)];
    return pages(child, `${route}/${entry.name.startsWith("[") ? "x" : entry.name}`);
  });
}

test("every page is private and revalidated", () => {
  // The docs host's short addresses and a missing page are answered by pages too.
  const addresses = [...new Set([...pages(), "/auth", "/no-such-page"])];
  for (const known of ["/", "/pricing", "/blog/x", "/docs", "/docs/x", "/status"]) assert.ok(addresses.includes(known), known);
  for (const address of addresses) {
    const directives = (cacheControl(address) ?? "").split(",").map((d) => d.trim());
    for (const wanted of ["private", "no-cache"]) assert.ok(directives.includes(wanted), `${address}: ${wanted} missing from "${directives}"`);
    assert.ok(!directives.some((d) => /^(public|s-maxage|stale-while-revalidate)/.test(d)), `${address}: "${directives}"`);
  }
});

test("files keep their own caching", () => {
  for (const address of ["/_next/static/x", "/api/version", "/logo.svg", "/opengraph-image"]) assert.equal(cacheControl(address), undefined, address);
});
