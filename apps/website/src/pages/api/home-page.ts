import type { NextApiRequest, NextApiResponse } from "next";
import { sendHomePage } from "@/lib/send-home-page";

/**
 * Sends a home page from memory. Only the middleware leads here, by a rewrite of "/"; anybody else gets a 404.
 *
 * The one file of the Pages Router: a route handler of the App Router cannot send a body that is already compressed
 * (Next.js drops its Content-Encoding), this kind of route writes to the Node.js response itself.
 */
export default function handler(req: NextApiRequest, res: NextApiResponse) {
  return sendHomePage(req, res);
}
