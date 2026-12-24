import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import { gzipSync } from "node:zlib";
import { LOCALE_CODES } from "@basefyio/i18n";
import { homeVariant } from "./home-cache.ts";
import { FILL_HEADER, handOver, MAX_PAGES, PAGE_HEADER, takePage } from "./home-pages.ts";
import { decideRoute } from "./i18n/routing.ts";
import { pageCache, type CachedPage } from "./page-cache.ts";
import { sendHomePage } from "./send-home-page.ts";

let n = 0;
const page = (text: string): CachedPage => ({ gzip: new Uint8Array(gzipSync(text)), id: `${text} ${++n}`, headers: { "content-type": "text/html" }, partial: false });

/** The cache with the times of production and a clock of our own. */
function setup(max: number) {
  const clock = { t: 1_000_000 };
  const get = pageCache({ freshMs: 30_000, maxAgeMs: 60_000, partialMs: 5_000, retryMs: 10_000, max, now: () => clock.t });
  return { clock, ask: (key: string) => get(key, async () => page(key)) };
}

test("a page asked for all the time is never lost, however many others are rendered meanwhile", async () => {
  const { clock, ask } = setup(24);
  let renders = 0;
  for (let i = 0; i < 1200; i++) {
    clock.t += 50; // Far more variants than places: 20 renders a second, for a minute.
    const other = await ask(`v${i % 71}`);
    if (other?.state === "miss") renders++;
    for (const a of [other, await ask("steady")]) {
      const handed = handOver(a!.page, clock.t);
      assert.ok(handed, `visit ${i}: no room`);
      assert.equal(takePage(handed), a!.page, `visit ${i}, ${renders} renders`);
      await a!.refresh;
    }
  }
  assert.equal(renders, 1200);
});

test("a page stays for every answer that waits for it, after the cache has dropped it too", async () => {
  const { ask } = setup(2);
  const first = (await ask("steady"))!.page;
  const handed = Array.from({ length: 500 }, () => handOver(first));
  for (let i = 0; i < 500; i++) takePage(handOver((await ask(`v${i}`))!.page)!);
  assert.notEqual((await ask("steady"))!.page, first, "the cache has a new one");
  for (const h of handed) assert.equal(takePage(h!), first);
  assert.equal(takePage(handed[0]!), "lost", "nothing is kept after the last answer");
});

test("memory is bounded without dropping a promised page", () => {
  const t0 = performance.now();
  const pages = Array.from({ length: MAX_PAGES }, () => page("waiting"));
  const handed = pages.map((p) => handOver(p, t0));
  assert.ok(handed.every(Boolean));
  assert.equal(handOver(page("one too many"), t0 + 60_000), null);
  assert.ok(handOver(pages[0], t0 + 60_000), "a page that lies there already costs nothing");
  // Answers that never came for their page make room after a minute; the one asked for again since stays.
  assert.ok(handOver(page("later"), t0 + 60_001));
  assert.equal(takePage(handed[0]!), pages[0]);
  assert.equal(takePage(handed[1]!), "lost");
});

test("the cache has a place for every variant there can be", () => {
  const found = new Set<string>();
  const letters = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"];
  const countries = [null, ...letters.flatMap((a) => letters.map((b) => a + b))];
  const enabled = LOCALE_CODES;
  for (const cookie of [null, ...LOCALE_CODES]) for (const language of [null, ...LOCALE_CODES]) for (const country of countries) {
    const decision = decideRoute({
      host: "basefyio.com", pathname: "/", search: "", method: "GET", cookie: cookie && `bf_locale=${cookie}`, acceptLanguage: language,
      country, fetchDest: "document", enabled, docsSections: [],
    });
    assert.equal(decision.kind, "render");
    if (decision.kind === "render") found.add(`${decision.locale} ${decision.source}`);
  }
  // Signed in or not, https or http.
  assert.ok(found.size * 4 <= MAX_PAGES, `${found.size * 4} variants, ${MAX_PAGES} places`);
  assert.ok(found.size * 4 > MAX_PAGES * 0.9, `${found.size * 4} variants: the formula of MAX_PAGES no longer fits the routing`);
  const variant = (proto: string) => homeVariant(
    { method: "GET", pathname: "/", search: "", headers: new Headers({ host: "basefyio.com", accept: "text/html", "x-forwarded-proto": proto }), cookie: () => undefined },
    { kind: "render", rewrite: null, locale: "en", source: "default", vary: true }, "https://basefyio.com",
  )?.proto;
  assert.deepEqual(["https", "http", "anything", ""].map(variant), ["https", "http", "https", "https"]);
});

/** A server that sends home pages the way the route does, and stands for the website's own port. */
async function serve(t: TestContext, render: http.RequestListener) {
  const server = http.createServer((req, res) => {
    if (req.url === "/") render(req, res);
    else void sendHomePage(req, res, String((server.address() as AddressInfo).port));
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  t.after(() => server.close());
  return (headers: Record<string, string>) => fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/home-page`, { headers });
}

test("the route sends the page handed over, and a 404 only to a request the middleware did not send", async (t) => {
  const ask = await serve(t, () => assert.fail("nothing to render"));
  for (const encoding of ["gzip", "identity"]) {
    const res = await ask({ [PAGE_HEADER]: handOver(page("<html>mine</html>"))!, "accept-encoding": encoding });
    assert.deepEqual([res.status, res.headers.get("content-type"), await res.text()], [200, "text/html", "<html>mine</html>"]);
  }
  for (const headers of [{}, { [PAGE_HEADER]: "guess" }] as Record<string, string>[]) assert.equal((await ask(headers)).status, 404);
});

test("a visitor whose page is lost gets it rendered, never a 404", async (t) => {
  t.mock.method(console, "error", () => {});
  const lost = () => { const handed = handOver(page("gone"))!; takePage(handed); return handed; };
  let status = 200;
  let sent: http.IncomingHttpHeaders = {};
  const ask = await serve(t, (req, res) => {
    sent = req.headers;
    res.writeHead(status, { "content-type": "text/html; charset=utf-8", vary: "Cookie", "set-cookie": "a=b" }).end("<html>rendered</html>");
  });
  const res = await ask({ [PAGE_HEADER]: lost(), "accept-language": "tr", cookie: "bf_locale=de", "x-forwarded-host": "basefyio.com", authorization: "x" });
  assert.deepEqual([res.status, res.headers.get("content-type"), res.headers.get("vary"), res.headers.get("set-cookie"), await res.text()], [200, "text/html; charset=utf-8", "Cookie", null, "<html>rendered</html>"]);
  assert.deepEqual([sent["accept-language"], sent.cookie, sent["x-forwarded-host"], sent.authorization, sent[PAGE_HEADER]], ["tr", "bf_locale=de", "basefyio.com", undefined, undefined]);
  assert.ok(sent[FILL_HEADER], "never answered from the cache, so it cannot come back here");
  status = 500;
  const failed = await ask({ [PAGE_HEADER]: lost() });
  assert.deepEqual([failed.status, failed.headers.get("retry-after")], [503, "1"]);
});
