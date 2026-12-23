// Asks a running production build for the home page the way different visitors do, one by one and all at once, and
// checks that each gets their own page. Languages en and tr must be on:
//   npm run build && (cd .next/standalone && I18N_SITE_LOCALES=en,tr PORT=3999 node server.js)
//   npm run home:check -- http://127.0.0.1:3999 [host]
// `host` is the address the build was made for (NEXT_PUBLIC_SITE_URL, normally basefyio.com): only that one is kept.
import http from "node:http";
import { gunzipSync } from "node:zlib";

const base = new URL(process.argv[2] ?? "http://127.0.0.1:3002");
const PAGE = { host: process.argv[3] ?? "basefyio.com", "x-forwarded-proto": "https", accept: "text/html", "sec-fetch-dest": "document", "user-agent": "Mozilla/5.0 Chrome/140" };

/** name, headers, language, source, signed in */
const VISITORS = [
  ["no header at all", {}, "en", "default"],
  ["Accept-Language en", { "accept-language": "en-US,en;q=0.9" }, "en", "accept-language"],
  ["Accept-Language tr", { "accept-language": "tr-TR,tr;q=0.9" }, "tr", "accept-language"],
  ["Accept-Language de, not switched on", { "accept-language": "de" }, "en", "default"],
  ["country TR", { "accept-language": "en-US", "cf-ipcountry": "TR" }, "tr", "country"],
  ["country TR, crawler", { "cf-ipcountry": "TR" }, "en", "default"],
  ["cookie en over TR", { "accept-language": "tr", "cf-ipcountry": "TR", cookie: "bf_locale=en" }, "en", "cookie"],
  ["cookie tr over en", { "accept-language": "en", cookie: "bf_locale=tr" }, "tr", "cookie"],
  ["signed in, en", { "accept-language": "en", cookie: "basefyio_logged_in=1" }, "en", "accept-language", true],
  ["signed in, tr", { cookie: "bf_locale=tr; bf_logged_in=1" }, "tr", "cookie", true],
];

function get(headers, path = "/") {
  return new Promise((ok, no) => {
    http.get({ host: base.hostname, port: base.port, path, headers: { host: PAGE.host, ...headers } }, (res) => {
      const parts = [];
      res.on("data", (d) => parts.push(d));
      res.on("end", () => ok({ status: res.statusCode, headers: res.headers, body: (res.headers["content-encoding"] === "gzip" ? gunzipSync(Buffer.concat(parts)) : Buffer.concat(parts)).toString() }));
    }).on("error", no);
  });
}

let failures = 0;
function check(good, what) {
  if (good) return;
  if (++failures <= 10) console.error("FAIL", what);
}

const states = {};
let asked = 0;
async function visit([name, headers, locale, source, signedIn = false], how) {
  const encoding = asked++ % 3 ? { "accept-encoding": "gzip, br" } : {};
  const res = await get({ ...PAGE, ...headers, ...encoding });
  const tag = /<html\b[^>]*>/.exec(res.body)?.[0] ?? "";
  const header = res.body.slice(res.body.indexOf("<header"), res.body.indexOf("</header>"));
  const at = `${how}: ${name}`;
  check(res.status === 200, `${at}: status ${res.status}`);
  check(tag.includes(` lang="${locale}"`) && tag.includes(` data-locale-source="${source}"`), `${at}: ${tag.slice(0, 90)}`);
  check(res.headers["cache-control"] === "private, no-cache, must-revalidate", `${at}: cache-control ${res.headers["cache-control"]}`);
  if (encoding["accept-encoding"]) check(res.headers["content-encoding"] === "gzip", `${at}: not compressed`);
  check(!res.headers["set-cookie"], `${at}: set-cookie`);
  // The header offers signing in only to a visitor without a session.
  check(header.length > 0 && /href="[^"]*\/login"/.test(header) === !signedIn, `${at}: signed in should be ${signedIn}`);
  const state = res.headers["x-home-cache"] ?? "rendered";
  states[state] = (states[state] ?? 0) + 1;
}

for (const how of ["first", "second"]) for (const v of VISITORS) await visit(v, how);
for (let round = 0; round < 10; round++) await Promise.all(Array.from({ length: 40 }, (_, i) => visit(VISITORS[(i * 7 + round) % VISITORS.length], "at once")));

const rsc = await get({ rsc: "1", accept: "*/*", "sec-fetch-dest": "empty", "accept-language": "tr" }, "/?_rsc=abc");
check(rsc.headers["content-type"]?.startsWith("text/x-component") && !rsc.headers["x-home-cache"], `RSC request: ${rsc.headers["content-type"]}`);
const query = await get({ ...PAGE, "accept-language": "tr" }, "/?utm_source=x");
check(query.body.includes('lang="tr"') && !query.headers["x-home-cache"], "an address with a query is rendered");
const forged = await get({ ...PAGE, "accept-language": "en", "x-bf-home-fill": "guess", "x-bf-locale": "tr", "x-bf-locale-source": "cookie" });
check(forged.body.includes('data-locale-source="accept-language"'), "a forged fill request decides nothing");

const direct = await get(PAGE, "/api/home-page");
check(direct.status === 404, `the route behind the cache answers nobody directly: ${direct.status}`);

check(states.hit > 300, `most visits come from memory: ${JSON.stringify(states)}`);

console.log(`home page: ${failures ? `${failures} failures` : "every visitor got their own page"}`, states);
process.exit(failures ? 1 : 0);
