import { gunzipSync } from "node:zlib";
import type { NextApiRequest, NextApiResponse } from "next";
import { acceptsGzip, pageById, PAGE_HEADER } from "@/lib/home-pages";

/**
 * Sends a home page from memory. Only the middleware leads here, by a rewrite of "/"; anybody else gets a 404.
 *
 * The one file of the Pages Router: a route handler of the App Router cannot send a body that is already compressed
 * (Next.js drops its Content-Encoding), this kind of route writes to the Node.js response itself.
 */
export default function handler(req: NextApiRequest, res: NextApiResponse) {
  const page = pageById(req.headers[PAGE_HEADER]);
  if (!page) {
    res.setHeader("Cache-Control", "no-store");
    res.status(404).end("Not found");
    return;
  }
  for (const [name, value] of Object.entries(page.headers)) res.setHeader(name, value);
  const zipped = acceptsGzip(req.headers["accept-encoding"]);
  if (zipped) res.setHeader("Content-Encoding", "gzip");
  const body = zipped ? page.gzip : gunzipSync(page.gzip);
  res.setHeader("Content-Length", body.byteLength);
  res.end(body);
}
