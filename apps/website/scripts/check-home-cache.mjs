// Asks a running production build for the home page the way different visitors do, one by one, all at once, and while
// every variant of the page is asked for as fast as the server answers. Checks that each gets their own page:
//   npm run build && (cd .next/standalone && I18N_SITE_LOCALES=en,tr PORT=3999 node server.js)
//   I18N_SITE_LOCALES=en,tr npm run home:check -- http://127.0.0.1:3999 [host] [languages]
// `languages` (or I18N_SITE_LOCALES) is the list the server was started with; what a visitor must get comes from the
// routing rules (src/lib/i18n/routing.ts). `host` is the address the build was made for (NEXT_PUBLIC_SITE_URL, normally
// basefyio.com): only that one is kept. With HOME_PAGE_CACHE=off, as on the server, no page may come from memory.
import http from "node:http";
import { gunzipSync } from "node:zlib";
import { LOCALE_CODES, parseLocaleList } from "@basefyio/i18n";
import { localeForCountry } from "@basefyio/i18n/countries";
import { decideRoute } from "../src/lib/i18n/routing.ts";

const base = new URL(process.argv[2] ?? "http://127.0.0.1:3002");
const host = process.argv[3] ?? "basefyio.com";
const enabled = parseLocaleList(process.argv[4] ?? process.env.I18N_SITE_LOCALES);
const off = process.env.HOME_PAGE_CACHE === "off";
const CHURN_MS = 40_000; // Longer than a page stays fresh, so that every page is also replaced while it is asked for.
const PAGE = { host, "x-forwarded-proto": "https", accept: "text/html", "sec-fetch-dest": "document", "user-agent": "Mozilla/5.0 Chrome/140" };

/** A country that leads to the language, or undefined (hi). */
const LETTERS = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"];
const countryOf = (locale) => LETTERS.flatMap((a) => LETTERS.map((b) => a + b)).find((c) => localeForCountry(c, enabled) === locale);

/** What the routing rules say this visitor gets. */
function visitor(name, headers) {
  const { locale, source } = decideRoute({
    host, pathname: "/", search: "", method: "GET", cookie: headers.cookie ?? null, acceptLanguage: headers["accept-language"] ?? null,
    country: headers["cf-ipcountry"] ?? null, fetchDest: "document", enabled, docsSections: [],
  });
  return { name, headers, locale, source, signedIn: /logged_in=1/.test(headers.cookie ?? "") };
}

/** One visitor for every variant of the page: language x where it came from x signed in or not. */
const signedOut = [["no header at all", {}]];
for (const locale of enabled) {
  const other = enabled.find((l) => l !== locale) ?? "en";
  const country = countryOf(locale);
  signedOut.push([`Accept-Language ${locale}`, { "accept-language": `${locale},${locale.split("-")[0]};q=0.9` }]);
  signedOut.push([`cookie ${locale} over ${other}`, { "accept-language": other, cookie: `bf_locale=${locale}` }]);
  if (country) signedOut.push([`country ${country}`, { "accept-language": other, "cf-ipcountry": country }]);
}
const variants = signedOut.flatMap(([name, headers], i) => [
  visitor(name, headers),
  visitor(`${name}, signed in`, { ...headers, cookie: [headers.cookie, i % 2 ? "bf_logged_in=1" : "basefyio_logged_in=1"].filter(Boolean).join("; ") }),
]);
const switchedOff = LOCALE_CODES.find((l) => !enabled.includes(l)) ?? "sw";
const VISITORS = [
  ...variants,
  visitor(`Accept-Language ${switchedOff}, not switched on`, { "accept-language": switchedOff }),
  visitor(`cookie ${switchedOff}, not switched on`, { "accept-language": "en", cookie: `bf_locale=${switchedOff}` }),
  visitor("country TR, crawler", { "cf-ipcountry": "TR" }),
  visitor("cookie en over TR", { "accept-language": "tr", "cf-ipcountry": "TR", cookie: "bf_locale=en" }),
];

function get(headers, path = "/") {
  return new Promise((ok, no) => {
    http.get({ host: base.hostname, port: base.port, path, headers: { host, ...headers } }, (res) => {
      const parts = [];
      res.on("data", (d) => parts.push(d));
      res.on("error", no);
      res.on("end", () => {
        const sent = Buffer.concat(parts);
        ok({ status: res.statusCode, headers: res.headers, body: (res.headers["content-encoding"] === "gzip" ? gunzipSync(sent) : sent).toString() });
      });
    }).on("error", no);
  });
}

let failures = 0;
function check(good, what) {
  if (good) return true;
  if (++failures <= 10) console.error("FAIL", what);
  return false;
}

const count = (of, key) => { of[key] = (of[key] ?? 0) + 1; };
const wrong = {};
let asked = 0;
async function visit({ name, headers, locale, source, signedIn }, how, states) {
  const encoding = asked++ % 3 ? { "accept-encoding": "gzip, br" } : {};
  const res = await get({ ...PAGE, ...headers, ...encoding });
  const tag = /<html\b[^>]*>/.exec(res.body)?.[0] ?? "";
  const header = res.body.slice(res.body.indexOf("<header"), res.body.indexOf("</header>"));
  const at = `${how}: ${name}`;
  const ok = check(res.status === 200, `${at}: status ${res.status}`);
  const own = check(tag.includes(` lang="${locale}"`) && tag.includes(` data-locale-source="${source}"`), `${at}: should be ${locale} from ${source}: ${tag.slice(0, 90)}`);
  if (!ok || !own) count(wrong, `${how}: ${ok ? "another page" : res.status}`);
  check(res.headers["cache-control"] === "private, no-cache, must-revalidate", `${at}: cache-control ${res.headers["cache-control"]}`);
  if (encoding["accept-encoding"]) check(res.headers["content-encoding"] === "gzip", `${at}: not compressed`);
  check(!res.headers["set-cookie"], `${at}: set-cookie`);
  // The header offers signing in only to a visitor without a session.
  check(header.length > 0 && /href="[^"]*\/login"/.test(header) === !signedIn, `${at}: signed in should be ${signedIn}`);
  count(states, res.headers["x-home-cache"] ?? "rendered");
}

const found = new Set(variants.map((v) => `${v.locale} ${v.source} ${v.signedIn}`)).size;
check(found === variants.length, `each visitor stands for a variant of their own: ${found} of ${variants.length}`);
for (const l of enabled) check(variants.some((v) => v.locale === l && v.source === "cookie"), `no visitor for ${l}`);
console.log(`languages ${enabled.join(",")}: ${variants.length} variants of the page${off ? ", cache switched off" : ""}`);

const states = {};
for (const how of ["first", "second"]) for (const v of VISITORS) await visit(v, how, states);
const ROUNDS = Math.max(10, Math.ceil(VISITORS.length / 4));
for (let round = 0; round < ROUNDS; round++) {
  await Promise.all(Array.from({ length: 40 }, (_, i) => visit(VISITORS[(i * 7 + round) % VISITORS.length], "at once", states)));
}
console.log("one by one and all at once:", states);
const total = 2 * VISITORS.length + ROUNDS * 40;
if (!off) check((states.hit ?? 0) + (states.stale ?? 0) > total * 0.7, `most visits come from memory: ${JSON.stringify(states)}`);

// Every variant in turn, over http and https, against one visitor who keeps asking for the same page: whatever the others
// make the server render, a page must not get lost between the cache and the route that sends it.
const steady = {}, others = {};
const until = Date.now() + (off ? 5_000 : CHURN_MS);
let turn = 0;
async function churn() {
  while (Date.now() < until) {
    const n = turn++;
    const v = variants[n % variants.length];
    const proto = Math.floor(n / variants.length) % 2 ? "http" : "https";
    await visit({ ...v, headers: { ...v.headers, "x-forwarded-proto": proto } }, "churn", others);
  }
}
async function same() {
  while (Date.now() < until) {
    await visit(variants[0], "steady visitor", steady);
    await new Promise((r) => setTimeout(r, 20));
  }
}
await Promise.all([same(), ...Array.from({ length: 8 }, churn)]);
console.log("steady visitor:", steady, "the others meanwhile:", others);
if (!off) {
  // Each variant is rendered for a visitor once; from then on it is renewed in the background.
  check((others.miss ?? 0) <= 2 * variants.length, `ordinary traffic pushes pages out: ${others.miss} visitors waited for a render`);
}

const rsc = await get({ rsc: "1", accept: "*/*", "sec-fetch-dest": "empty", "accept-language": "tr" }, "/?_rsc=abc");
check(rsc.headers["content-type"]?.startsWith("text/x-component") && !rsc.headers["x-home-cache"], `RSC request: ${rsc.headers["content-type"]}`);
const last = variants.findLast((v) => v.source === "accept-language");
const query = await get({ ...PAGE, ...last.headers }, "/?utm_source=x");
check(query.body.includes(`lang="${last.locale}"`) && !query.headers["x-home-cache"], "an address with a query is rendered");
const forged = await get({ ...PAGE, "accept-language": "en", "x-bf-home-fill": "guess", "x-bf-locale": enabled.at(-1), "x-bf-locale-source": "cookie" });
check(forged.body.includes('data-locale-source="accept-language"'), "a forged fill request decides nothing");
for (const headers of [{}, { "x-bf-home-page": "guess" }]) {
  const direct = await get({ ...PAGE, ...headers }, "/api/home-page");
  check(direct.status === 404, `the route behind the cache answers nobody directly: ${direct.status}`);
}
if (off) check(Object.keys({ ...states, ...steady, ...others }).join() === "rendered", "the cache is off, but pages came from it");

const lost = Object.keys(wrong).length ? JSON.stringify(wrong) : "none";
console.log(`answers on "/" that were not the visitor's own page: ${lost} (of ${asked})`);
console.log(`home page: ${failures ? `${failures} failures` : "every visitor got their own page"}`);
process.exit(failures ? 1 : 0);
