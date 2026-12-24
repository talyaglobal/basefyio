// Run: npm test (node --test; Node strips the types).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { LOCALES } from "@basefyio/i18n";
import { decideRoute, DOCS_ALIASES, type RouteInput } from "./routing.ts";

const SITE = new URL("../../../", import.meta.url).pathname;
const manifest = JSON.parse(fs.readFileSync(path.join(SITE, "src/lib/docs/manifest.json"), "utf8"));
const docsSections = Object.keys(manifest.pages).filter((s) => s !== "index").map((s) => `/${s}`);

const EN = ["en"];
const MANY = ["en", "tr", "de", "ar"];
type Over = Partial<RouteInput>;

function route(url: string, over: Over = {}) {
  const [, host, pathname, search] = /^([^/]+)(\/[^?]*)(\?.*)?$/.exec(url) as RegExpExecArray;
  return decideRoute({
    host, pathname, search: search ?? "", method: "GET", cookie: null, acceptLanguage: null, country: null, fetchDest: null, enabled: MANY, docsSections, mode: "prefixed", translated: (_kind, _slug, locale) => locale === "en", ...over,
  });
}
/** One line per decision: "307 https://…", or "render <path> <locale> <source>", then the canonical and Vary. */
function show(d: ReturnType<typeof decideRoute>): string {
  if (d.kind === "redirect") return `${d.status} ${d.location}${d.vary ? " vary" : ""}`;
  return `render ${d.rewrite ?? "-"} ${d.locale} ${d.source}${d.canonical ? ` <${d.canonical}>` : ""}${d.vary ? " vary" : ""}`;
}
function table(name: string, rows: Array<[url: string, expected: string, over?: Over]>) {
  test(name, () => {
    for (const [url, expected, over] of rows) assert.equal(show(route(url, over)), expected, `${url} ${JSON.stringify(over ?? {})}`);
  });
}

/** The same for the site's own mode: `mode` is left out, so the constant decides. */
function plainTable(name: string, rows: Array<[url: string, expected: string, over?: Over]>) {
  table(`plain: ${name}`, rows.map(([url, expected, over]) => [url, expected, { ...over, mode: undefined }]));
}

const HOST_RULES: Array<[string, string]> = [
  // docs.<apex>
  ["docs.basefyio.com/", "render /docs en default <https://docs.basefyio.com/>"],
  ["docs.basefyio.com/auth", "render /docs/auth en default <https://docs.basefyio.com/auth>"],
  ["docs.basefyio.com/api", "render /docs/api en default <https://docs.basefyio.com/api>"],
  ["docs.basefyio.com/auth/more", "render /docs/auth/more en default <https://docs.basefyio.com/auth/more>"],
  ["docs.basefyio.com/docs", "308 https://docs.basefyio.com/"],
  ["docs.basefyio.com/docs/auth?a=1", "308 https://docs.basefyio.com/auth?a=1"],
  ["docs.basefyio.com/embeddings", "308 https://docs.basefyio.com/ai"],
  ["docs.basefyio.com/vector", "308 https://docs.basefyio.com/ai"],
  ["docs.basefyio.com/pitr?x=1", "308 https://docs.basefyio.com/backups?x=1"],
  ["docs.basefyio.com/rest-api", "308 https://docs.basefyio.com/api"],
  ["docs.basefyio.com/rest-api?x=1", "308 https://docs.basefyio.com/api?x=1"],
  ["docs.basefyio.com/connection", "308 https://docs.basefyio.com/connect"],
  ["docs.basefyio.com/backup", "308 https://docs.basefyio.com/backups"],
  // An alias is an exact name: anything below it is not a docs page, and the apex /docs form goes through the docs host first.
  ["docs.basefyio.com/backup/x", "308 https://basefyio.com/backup/x"],
  ["docs.basefyio.com/docs/rest-api", "308 https://docs.basefyio.com/rest-api"],
  ["basefyio.com/docs/connection", "308 https://docs.basefyio.com/connection"],
  ["docs.basefyio.com/pricing?x=1", "308 https://basefyio.com/pricing?x=1"],
  ["docs.basefyio.com/constructor", "308 https://basefyio.com/constructor"],
  ["docs.basefyio.com/kvkk", "308 https://basefyio.com/kvkk"],
  ["docs.basefyio.com/design", "308 https://basefyio.com/design"],
  ["docs.basefyio.com/opengraph-image", "308 https://basefyio.com/opengraph-image"],
  // status.<apex>
  ["status.basefyio.com/", "render /status en default"],
  ["status.basefyio.com/?month=2026-11", "render /status en default"],
  ["status.basefyio.com/status?month=2026-11", "308 https://status.basefyio.com/?month=2026-11"],
  ["status.basefyio.com/pricing", "308 https://basefyio.com/pricing"],
  // The apex
  ["basefyio.com/", "render - en default"],
  ["basefyio.com/pricing", "render - en default"],
  ["www.basefyio.com/pricing", "render - en default"],
  ["basefyio.com/docs", "308 https://docs.basefyio.com/"],
  ["basefyio.com/docs/auth?a=1", "308 https://docs.basefyio.com/auth?a=1"],
  ["www.basefyio.com/docs/auth", "308 https://docs.basefyio.com/auth"],
  ["basefyio.com/status", "308 https://status.basefyio.com/"],
  ["basefyio.com/status/x", "render - en default"],
  ["basefyio.com/docsx", "render - en default"],
  // Localhost and IPs: no host rules
  ["localhost:3002/docs/auth", "render - en default"],
  ["localhost:3002/status", "render - en default"],
  ["10.0.0.7:3000/", "render - en default"],
  // Port and case of the host
  ["BASEFYIO.com:443/docs", "308 https://docs.basefyio.com/"],
];

test("English only: today's host rules, whatever the browser sends, and nothing varies", () => {
  for (const mode of ["plain", "prefixed"] as const) for (const [url, expected] of HOST_RULES) {
    assert.equal(show(route(url, { enabled: EN, mode })), expected, url);
    for (const over of [{ acceptLanguage: "tr,de;q=0.8" }, { cookie: "bf_locale=tr" }, { acceptLanguage: "ja", country: "TR" }] as Over[]) {
      const got = route(url, { enabled: EN, mode, ...over });
      assert.equal(show(got), expected, `${mode} ${url} ${JSON.stringify(over)}`);
    }
  }
});

test("a permanent host redirect never depends on the language of the browser", () => {
  for (const mode of ["plain", "prefixed"] as const) for (const [url, expected] of HOST_RULES.filter(([, e]) => e.startsWith("308"))) {
    assert.equal(show(route(url, { acceptLanguage: "tr", cookie: "bf_locale=de", mode })), expected, `${mode} ${url}`);
  }
});

test("no host header: rendered as it is", () => {
  assert.equal(show(route("x/tr/pricing", { host: "" })), "render - en none");
});

table("prefixed: order of selection: prefix, cookie, country, Accept-Language, English", [
  ["basefyio.com/", "307 https://basefyio.com/tr vary", { acceptLanguage: "tr" }],
  ["basefyio.com/pricing?plan=pro", "307 https://basefyio.com/tr/pricing?plan=pro vary", { acceptLanguage: "tr-TR,en;q=0.5" }],
  ["basefyio.com/", "render - en cookie vary", { acceptLanguage: "tr", cookie: "a=b; bf_locale=en" }],
  ["basefyio.com/", "307 https://basefyio.com/de vary", { acceptLanguage: "tr", cookie: "bf_locale=de", country: "SA" }],
  ["basefyio.com/", "307 https://basefyio.com/tr vary", { acceptLanguage: "en-US,tr;q=0.8", country: "TR" }],
  ["basefyio.com/", "render - en country vary", { acceptLanguage: "tr", country: "US" }],
  ["basefyio.com/", "render - en accept-language vary", { acceptLanguage: "en-US,tr;q=0.8", country: "FR" }],
  ["basefyio.com/", "307 https://basefyio.com/tr vary", { acceptLanguage: "ku", country: "TR" }],
  ["basefyio.com/", "render - en default vary", { acceptLanguage: "ku", country: "XX" }],
  ["basefyio.com/", "render - en default vary", { cookie: "bf_locale=fr", acceptLanguage: "fr", country: "FR" }],
  ["basefyio.com/", "render - en default vary"],
  // A prefix always wins and is never redirected for language.
  ["basefyio.com/tr/pricing", "render /pricing tr prefix", { cookie: "bf_locale=de", acceptLanguage: "en" }],
  ["basefyio.com/tr", "render / tr prefix", { cookie: "bf_locale=en" }],
  ["basefyio.com/ar/pricing", "render /pricing ar prefix"],
]);

table("prefixed: prefixes on the three hosts", [
  ["docs.basefyio.com/", "307 https://docs.basefyio.com/tr vary", { acceptLanguage: "tr" }],
  ["docs.basefyio.com/auth", "307 https://docs.basefyio.com/tr/auth vary", { acceptLanguage: "tr" }],
  // Without a translation the canonical is the English page.
  ["docs.basefyio.com/tr", "render /docs tr prefix <https://docs.basefyio.com/>"],
  ["docs.basefyio.com/tr/auth", "render /docs/auth tr prefix <https://docs.basefyio.com/auth>"],
  ["docs.basefyio.com/tr", "render /docs tr prefix <https://docs.basefyio.com/tr>", { translated: () => true }],
  ["docs.basefyio.com/tr/auth", "render /docs/auth tr prefix <https://docs.basefyio.com/tr/auth>", { translated: () => true }],
  ["docs.basefyio.com/tr/docs", "308 https://docs.basefyio.com/tr"],
  ["docs.basefyio.com/tr/docs/auth?a=1", "308 https://docs.basefyio.com/tr/auth?a=1"],
  ["docs.basefyio.com/tr/pitr", "308 https://docs.basefyio.com/tr/backups"],
  ["docs.basefyio.com/tr/rest-api?x=1", "308 https://docs.basefyio.com/tr/api?x=1"],
  ["docs.basefyio.com/tr/connection", "308 https://docs.basefyio.com/tr/connect"],
  ["docs.basefyio.com/tr/backup", "308 https://docs.basefyio.com/tr/backups"],
  ["docs.basefyio.com/tr/api", "render /docs/api tr prefix <https://docs.basefyio.com/api>"],
  ["docs.basefyio.com/en/rest-api", "308 https://docs.basefyio.com/rest-api"],
  ["docs.basefyio.com/fr/rest-api", "307 https://docs.basefyio.com/rest-api"],
  ["docs.basefyio.com/tr/pricing", "308 https://basefyio.com/tr/pricing"],
  ["status.basefyio.com/", "307 https://status.basefyio.com/tr vary", { acceptLanguage: "tr" }],
  ["status.basefyio.com/tr", "render /status tr prefix"],
  ["status.basefyio.com/tr/status", "308 https://status.basefyio.com/tr"],
  ["status.basefyio.com/tr/pricing", "308 https://basefyio.com/tr/pricing"],
  ["basefyio.com/tr/docs", "308 https://docs.basefyio.com/tr"],
  ["basefyio.com/tr/docs/auth", "308 https://docs.basefyio.com/tr/auth"],
  ["basefyio.com/tr/status", "308 https://status.basefyio.com/tr"],
  ["localhost:3002/", "307 http://localhost:3002/tr vary", { acceptLanguage: "tr" }],
  ["localhost:3002/tr/docs/auth", "render /docs/auth tr prefix"],
]);

table("prefixed: prefixes without a page of their own", [
  ["basefyio.com/en/pricing?a=1", "308 https://basefyio.com/pricing?a=1"],
  ["basefyio.com/en", "308 https://basefyio.com/"],
  ["docs.basefyio.com/en/auth", "308 https://docs.basefyio.com/auth"],
  ["basefyio.com/fr/pricing?a=1", "307 https://basefyio.com/pricing?a=1"],
  ["docs.basefyio.com/fr/auth", "307 https://docs.basefyio.com/auth"],
  ["status.basefyio.com/fr", "307 https://status.basefyio.com/"],
  ["basefyio.com/tr/pricing", "307 https://basefyio.com/pricing", { enabled: EN }],
  // Not a prefix: an ordinary (missing) page.
  ["basefyio.com/pt-BR/pricing", "render - en default vary"],
  ["basefyio.com/tr/tr/pricing", "render /tr/pricing tr prefix"],
]);

table("excluded paths are never negotiated", [
  ["basefyio.com/kvkk", "render - en none", { acceptLanguage: "tr", cookie: "bf_locale=tr" }],
  ["basefyio.com/design", "render - en none", { acceptLanguage: "tr" }],
  ["basefyio.com/opengraph-image", "render - en none", { acceptLanguage: "tr" }],
  ["basefyio.com/apple-icon", "render - en none", { acceptLanguage: "tr" }],
  ["basefyio.com/tr/kvkk", "307 https://basefyio.com/kvkk"],
  ["basefyio.com/tr/design", "307 https://basefyio.com/design"],
]);

table("prefixed: only a page load is redirected for language", [
  ["basefyio.com/pricing", "307 https://basefyio.com/tr/pricing vary", { acceptLanguage: "tr", fetchDest: "document" }],
  ["basefyio.com/pricing", "307 https://basefyio.com/tr/pricing vary", { acceptLanguage: "tr", method: "HEAD" }],
  ["basefyio.com/pricing", "render - en none vary", { acceptLanguage: "tr", fetchDest: "empty" }],
  ["basefyio.com/pricing", "render - en none vary", { acceptLanguage: "tr", method: "POST" }],
]);

plainTable("the language is rendered in place: cookie, country, Accept-Language, English", [
  ["basefyio.com/", "render - tr accept-language vary", { acceptLanguage: "tr" }],
  ["basefyio.com/pricing?plan=pro", "render - tr accept-language vary", { acceptLanguage: "tr-TR,en;q=0.5", fetchDest: "document" }],
  ["basefyio.com/pricing", "render - en cookie vary", { acceptLanguage: "tr", cookie: "a=b; bf_locale=en" }],
  ["basefyio.com/pricing", "render - tr cookie vary", { acceptLanguage: "en", cookie: "bf_locale=tr" }],
  ["basefyio.com/", "render - de cookie vary", { acceptLanguage: "tr", cookie: "bf_locale=de", country: "SA" }],
  // The country wins over the browser's language where its own language is switched on, English included.
  ["basefyio.com/", "render - tr country vary", { acceptLanguage: "en-US,en;q=0.9", country: "TR" }],
  ["basefyio.com/", "render - en country vary", { acceptLanguage: "tr-TR,tr", country: "US" }],
  ["basefyio.com/", "render - tr accept-language vary", { acceptLanguage: "tr-TR,tr", country: "DE", enabled: ["en", "tr"] }],
  ["basefyio.com/", "render - tr accept-language vary", { acceptLanguage: "tr-TR,tr", country: "CA" }],
  ["basefyio.com/", "render - en cookie vary", { acceptLanguage: "tr", country: "TR", cookie: "bf_locale=en" }],
  ["basefyio.com/", "render - tr cookie vary", { acceptLanguage: "en", country: "US", cookie: "bf_locale=tr" }],
  // Neither the country nor the browser names a language the site has: English.
  ["basefyio.com/", "render - tr country vary", { acceptLanguage: "ja", country: "TR" }],
  ["basefyio.com/", "render - tr country vary", { acceptLanguage: "ja", country: "tr" }],
  ["basefyio.com/", "render - en default vary", { acceptLanguage: "ja", country: "JP" }],
  ["basefyio.com/", "render - en default vary", { acceptLanguage: "ja", country: "XX" }],
  ["basefyio.com/", "render - en default vary", { acceptLanguage: "ja", country: "T1" }],
  ["basefyio.com/", "render - en default vary", { acceptLanguage: "ja" }],
  ["basefyio.com/", "render - en cookie vary", { acceptLanguage: "ja", country: "TR", cookie: "bf_locale=en" }],
  // The time zone hint is the dashboard's: its cookie reaches the site and means nothing here.
  ["basefyio.com/", "render - en default vary", { acceptLanguage: "ja", cookie: "bf_tz_locale=tr" }],
  ["basefyio.com/", "render - en default vary", { acceptLanguage: "fr", cookie: "bf_locale=fr", country: "FR" }],
  // A crawler sends neither a language nor a cookie.
  ["basefyio.com/", "render - en default vary"],
  ["basefyio.com/pricing", "render - en default vary"],
]);

plainTable("a crawler gets English from any country", [
  ["basefyio.com/", "render - en default vary", { country: "TR" }],
  ["basefyio.com/pricing", "render - en default vary", { country: "DE", acceptLanguage: "" }],
  ["docs.basefyio.com/auth", "render /docs/auth en default <https://docs.basefyio.com/auth> vary", { country: "TR", acceptLanguage: "*" }],
]);
table("prefixed: a crawler is not redirected for its country", [["basefyio.com/", "render - en default vary", { country: "TR" }]]);

plainTable("a Traditional Chinese reader in China is not given Simplified Chinese", [
  ["basefyio.com/", "render - en default vary", { country: "CN", acceptLanguage: "zh-TW,zh;q=0.9", enabled: ["en", "zh-Hans"] }],
  ["basefyio.com/", "render - zh-Hans country vary", { country: "CN", acceptLanguage: "ja", enabled: ["en", "zh-Hans"] }],
]);

plainTable("a fetch gets the language of the page it comes from", [
  ["basefyio.com/pricing", "render - tr accept-language vary", { acceptLanguage: "tr", fetchDest: "empty" }],
  ["basefyio.com/pricing", "render - tr cookie vary", { acceptLanguage: "en", cookie: "bf_locale=tr", fetchDest: "empty" }],
  ["basefyio.com/pricing", "render - tr country vary", { acceptLanguage: "en", country: "TR", fetchDest: "empty" }],
  ["basefyio.com/pricing", "render - en cookie vary", { acceptLanguage: "tr", cookie: "bf_locale=en", fetchDest: "empty" }],
  ["basefyio.com/pricing", "render - tr accept-language vary", { acceptLanguage: "tr", method: "HEAD" }],
  ["basefyio.com/pricing", "render - tr accept-language vary", { acceptLanguage: "tr", method: "POST" }],
]);

plainTable("a language prefix leads to the address without it, on the same host", [
  ["basefyio.com/en/pricing?a=1", "308 https://basefyio.com/pricing?a=1"],
  ["basefyio.com/en", "308 https://basefyio.com/"],
  ["basefyio.com/tr", "307 https://basefyio.com/"],
  ["basefyio.com/tr/pricing?a=1", "307 https://basefyio.com/pricing?a=1", { cookie: "bf_locale=de", acceptLanguage: "tr" }],
  // Switched off, or the only language: the same answer.
  ["basefyio.com/fr/pricing", "307 https://basefyio.com/pricing"],
  ["basefyio.com/tr/pricing", "307 https://basefyio.com/pricing", { enabled: EN }],
  ["docs.basefyio.com/tr/auth?a=1", "307 https://docs.basefyio.com/auth?a=1"],
  ["docs.basefyio.com/tr/rest-api", "307 https://docs.basefyio.com/rest-api"],
  ["docs.basefyio.com/en/auth", "308 https://docs.basefyio.com/auth"],
  ["status.basefyio.com/tr", "307 https://status.basefyio.com/"],
  ["basefyio.com/tr/docs/auth", "307 https://basefyio.com/docs/auth"],
  ["basefyio.com/tr/kvkk", "307 https://basefyio.com/kvkk"],
  ["localhost:3002/tr/docs/auth", "307 http://localhost:3002/docs/auth"],
  // Not a prefix: an ordinary (missing) page.
  ["basefyio.com/pt-BR/pricing", "render - en default vary"],
]);

plainTable("the docs and status hosts", [
  ["docs.basefyio.com/", "render /docs tr accept-language <https://docs.basefyio.com/> vary", { acceptLanguage: "tr" }],
  ["docs.basefyio.com/auth", "render /docs/auth tr accept-language <https://docs.basefyio.com/auth> vary", { acceptLanguage: "tr" }],
  ["docs.basefyio.com/auth", "render /docs/auth tr cookie <https://docs.basefyio.com/auth> vary", { cookie: "bf_locale=tr", translated: () => true }],
  ["docs.basefyio.com/pitr", "308 https://docs.basefyio.com/backups", { acceptLanguage: "tr" }],
  ["status.basefyio.com/", "render /status tr accept-language vary", { acceptLanguage: "tr" }],
  ["docs.basefyio.com/auth", "render /docs/auth tr country <https://docs.basefyio.com/auth> vary", { acceptLanguage: "ja", country: "TR" }],
  ["status.basefyio.com/", "render /status tr country vary", { acceptLanguage: "ja", country: "TR" }],
  ["status.basefyio.com/pricing", "308 https://basefyio.com/pricing", { acceptLanguage: "tr" }],
  ["localhost:3002/docs/auth", "render - tr accept-language vary", { acceptLanguage: "tr" }],
]);

plainTable("excluded paths are never negotiated", [
  ["basefyio.com/kvkk", "render - en none", { acceptLanguage: "tr", cookie: "bf_locale=tr" }],
  ["basefyio.com/opengraph-image", "render - en none", { acceptLanguage: "tr" }],
]);

test("plain: no redirect of a language prefix is followed by another one for language", () => {
  for (const url of ["basefyio.com/tr/pricing", "docs.basefyio.com/tr/auth", "status.basefyio.com/tr"]) {
    const over: Over = { mode: undefined, acceptLanguage: "tr", cookie: "bf_locale=tr" };
    const first = route(url, over);
    assert.equal(first.kind, "redirect");
    if (first.kind === "redirect") assert.equal(route(first.location.replace("https://", ""), over).kind, "render", url);
  }
});

test("no route folder, docs page or docs alias is named like a language prefix", () => {
  const prefixes = new Set(["en", ...LOCALES.map((l) => l.prefix).filter((p): p is string => p !== null)]);
  const routes = fs.readdirSync(path.join(SITE, "src/app"), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  assert.ok(routes.includes("pricing") && docsSections.includes("/auth"));
  const names = [...routes, ...docsSections.map((s) => s.slice(1)), ...Object.keys(DOCS_ALIASES).map((s) => s.slice(1))];
  assert.deepEqual(names.filter((n) => prefixes.has(n)), []);
});
