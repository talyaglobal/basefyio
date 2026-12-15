import { docsMarkdownBySlug } from "@/lib/docs/source";

/*
 * The Markdown twin of every docs page: /docs/<slug>.md (and /docs/index.md for the home), on the
 * docs host /<slug>.md. next.config.mjs rewrites those addresses here. Rendered per request, like
 * the pages, so an installation's own API address is filled in.
 */
export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const body = docsMarkdownBySlug((await params).slug);
  if (body === null) return new Response("Not found\n", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
  return new Response(body, {
    headers: {
      "content-type": "text/markdown; charset=utf-8",
      "cache-control": "public, max-age=300, s-maxage=300",
    },
  });
}
