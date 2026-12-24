/**
 * The answer of pages/api/home-page.ts, apart from Next.js so that it is tested. A visitor of "/" never gets a 404
 * from here: if the page is not where the middleware left it, it is rendered for this visitor.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { gunzipSync } from "node:zlib";
import { acceptsGzip, FILL_HEADER, KEPT_HEADERS, PAGE_HEADER, takePage } from "./home-pages.ts";

const RENDER_TIMEOUT_MS = 8_000;

/** What decides the language, the host and the "Dashboard" button (HomeVariant). */
const VISITOR_HEADERS = ["accept-language", "cookie", "cf-ipcountry", "x-forwarded-host", "x-forwarded-proto", "user-agent"];

export async function sendHomePage(req: IncomingMessage, res: ServerResponse, port = process.env.PORT): Promise<void> {
  const page = takePage(req.headers[PAGE_HEADER]);
  if (page === "stranger") {
    res.statusCode = 404;
    res.setHeader("Cache-Control", "no-store");
    res.end("Not found");
    return;
  }
  if (page === "lost") return renderInstead(req, res, port);
  for (const [name, value] of Object.entries(page.headers)) res.setHeader(name, value);
  const zipped = acceptsGzip(req.headers["accept-encoding"]);
  if (zipped) res.setHeader("Content-Encoding", "gzip");
  const body = zipped ? page.gzip : gunzipSync(page.gzip);
  res.setHeader("Content-Length", body.byteLength);
  res.end(body);
}

/** The usual render, by a request with this visitor's own headers. The answer is theirs alone: nothing keeps it. */
async function renderInstead(req: IncomingMessage, res: ServerResponse, port: string | undefined): Promise<void> {
  console.error("[page-cache] a page was lost on its way to the visitor; rendering it for them");
  res.setHeader("X-Home-Cache", "lost");
  try {
    const headers = new Headers({ accept: "text/html", "accept-encoding": "identity", "x-forwarded-host": req.headers.host ?? "" });
    for (const name of VISITOR_HEADERS) {
      const value = req.headers[name];
      if (value) headers.set(name, String(value));
    }
    // Not the token of the cache: the middleware renders the page and decides the language as for any visitor.
    headers.set(FILL_HEADER, "none");
    const own = await fetch(`http://127.0.0.1:${port}/`, { headers, cache: "no-store", redirect: "manual", signal: AbortSignal.timeout(RENDER_TIMEOUT_MS) });
    const html = await own.text();
    if (own.status !== 200) throw new Error(`status ${own.status}`);
    for (const name of KEPT_HEADERS) {
      const value = own.headers.get(name);
      if (value) res.setHeader(name, value);
    }
    res.end(html);
  } catch (error) {
    console.error("[page-cache]", error instanceof Error ? error.message : error);
    res.statusCode = 503;
    res.setHeader("Retry-After", "1");
    res.end("Please try again in a moment.");
  }
}
