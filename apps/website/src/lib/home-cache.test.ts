import assert from "node:assert/strict";
import { test } from "node:test";
import { acceptPage, fillDecision, fillHeaders, homeVariant, PARTIAL_MARK, type HomeVariant } from "./home-cache.ts";
import { acceptsGzip, FILL_HEADER } from "./home-pages.ts";
import { decideRoute } from "./i18n/routing.ts";

const SITE = "https://basefyio.com";
const PAGE_LOAD = { host: "basefyio.com", "x-forwarded-proto": "https", accept: "text/html,*/*;q=0.8", "sec-fetch-dest": "document" };

/** What the middleware does with a request, up to the cache. */
function variantOf(headers: Record<string, string>, { path = "/", search = "", method = "GET", site = SITE } = {}): HomeVariant | null {
  const h = new Headers({ ...PAGE_LOAD, ...headers });
  const cookies = new Map((h.get("cookie") ?? "").split("; ").map((c) => c.split("=") as [string, string]));
  const decision = decideRoute({
    host: h.get("x-forwarded-host") || h.get("host") || "", pathname: path, search, method, cookie: h.get("cookie"),
    acceptLanguage: h.get("accept-language"), country: h.get("cf-ipcountry"), fetchDest: h.get("sec-fetch-dest"),
    enabled: ["en", "tr"], docsSections: ["/auth"],
  });
  return homeVariant({ method, pathname: path, search, headers: h, cookie: (n) => cookies.get(n) }, decision, site);
}

test("an installation on localhost keeps its own address", () => {
  const v = variantOf({ host: "localhost:3002" }, { site: "http://localhost:3002" });
  assert.deepEqual([v?.host, v?.proto], ["localhost:3002", "http"]);
  assert.equal(variantOf({ host: "localhost:9999" }, { site: "http://localhost:3002" }), null);
});

test("the variant carries the language of the request and where it came from", () => {
  const of = (h: Record<string, string>) => { const v = variantOf(h); return v && [v.locale, v.source, v.signedIn]; };
  assert.deepEqual(of({}), ["en", "default", false]);
  assert.deepEqual(of({ "accept-language": "en-US" }), ["en", "accept-language", false]);
  assert.deepEqual(of({ "accept-language": "tr" }), ["tr", "accept-language", false]);
  assert.deepEqual(of({ "accept-language": "en-US", "cf-ipcountry": "TR" }), ["tr", "country", false]);
  assert.deepEqual(of({ "accept-language": "tr", "cf-ipcountry": "TR", cookie: "bf_locale=en" }), ["en", "cookie", false]);
  assert.deepEqual(of({ cookie: "bf_locale=tr; basefyio_logged_in=1" }), ["tr", "cookie", true]);
  assert.deepEqual(of({ cookie: "bf_logged_in=0" }), ["en", "default", false]);
});

test("everything but a page load of the home page is rendered", () => {
  assert.ok(variantOf({}));
  assert.equal(variantOf({}, { path: "/pricing" }), null);
  assert.equal(variantOf({}, { search: "?utm_source=x" }), null);
  assert.equal(variantOf({}, { method: "HEAD" }), null);
  assert.equal(variantOf({ accept: "*/*" }), null, "an RSC request");
  assert.equal(variantOf({ "sec-fetch-dest": "empty" }), null);
  assert.equal(variantOf({ [FILL_HEADER]: "anything" }), null, "never answers itself");
  for (const host of ["docs.basefyio.com", "status.basefyio.com", "www.basefyio.com", "evil.example", "localhost", "127.0.0.1:3000", "10.0.0.7", "x.local", "basefyio.com:8080"]) assert.equal(variantOf({ host }), null, host);
  assert.equal(variantOf({ "x-forwarded-host": "docs.basefyio.com" }), null);
  assert.equal(variantOf({ "x-forwarded-host": "10.0.0.7" }), null, "a caller cannot add entries under names of its own");
});

test("the request that fills the cache is made from the variant alone", () => {
  const visitor = { "accept-language": "tr", cookie: "bf_locale=tr; basefyio_logged_in=1; secret=42", authorization: "Bearer x", "x-forwarded-for": "1.2.3.4" };
  const sent = fillHeaders(variantOf(visitor)!, "token");
  assert.deepEqual(sent, {
    [FILL_HEADER]: "token", "x-bf-locale": "tr", "x-bf-locale-source": "cookie", "x-forwarded-host": "basefyio.com", "x-forwarded-proto": "https",
    accept: "text/html", "accept-encoding": "identity", "user-agent": "basefyio-home-cache (as Bingbot)", cookie: "bf_logged_in=1",
  });
  assert.equal(fillHeaders(variantOf({})!).cookie, undefined);
});

test("only this process may bring its own language decision", () => {
  const sent = fillHeaders(variantOf({ "accept-language": "tr" })!, "token");
  assert.deepEqual(fillDecision(new Headers(sent), "token"), { locale: "tr", source: "accept-language" });
  assert.equal(fillDecision(new Headers(sent), "other"), null);
  assert.equal(fillDecision(new Headers(), "token"), null);
});

test("a page is kept only whole and in the right language", () => {
  const v = variantOf({ "accept-language": "tr" })!;
  const html = (tag: string, rest = "</html>") => `<!DOCTYPE html><html ${tag}><body>${rest}`;
  const headers = new Headers({ "content-type": "text/html; charset=utf-8", link: "<x>", "set-cookie": "a=b", vary: "rsc" });
  const good = 'lang="tr" dir="ltr" data-locale-source="accept-language"';
  const page = acceptPage({ status: 200, headers }, html(good), v);
  assert.deepEqual([page.headers, page.partial], [{ "content-type": "text/html; charset=utf-8", link: "<x>", vary: "rsc" }, false]);
  assert.equal(acceptPage({ status: 200, headers }, html(good, `<span hidden="" ${PARTIAL_MARK}></span></html>`), v).partial, true);
  assert.throws(() => acceptPage({ status: 500, headers }, html(good), v));
  assert.throws(() => acceptPage({ status: 200, headers: new Headers() }, html(good), v));
  assert.throws(() => acceptPage({ status: 200, headers }, html('lang="en" data-locale-source="accept-language"'), v));
  assert.throws(() => acceptPage({ status: 200, headers }, html('lang="tr" data-locale-source="cookie"'), v));
  assert.throws(() => acceptPage({ status: 200, headers }, html(good, "cut"), v));
});

test("gzip only for a client that takes it", () => {
  for (const yes of ["gzip", "gzip, deflate, br", "br;q=1.0, gzip;q=0.8", "*"]) assert.equal(acceptsGzip(yes), true, yes);
  for (const no of [undefined, "", "identity", "br", "gzip;q=0", "gzip; q=0.0, br"]) assert.equal(acceptsGzip(no), false, String(no));
});
