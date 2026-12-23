import { generateLlmsFullTxt } from "@basefyio/geo";
import { getSiteUrlFromRequest } from "@/lib/site-url";
import { createGeoProfile } from "@/lib/geo/profile";
import { englishTranslator } from "@/i18n/english-translator";
import { docsLlmsFull } from "@/lib/docs/source";

/**
 * /llms-full.txt — the llms.txt map plus the inlined, answer-bearing content
 * (FAQs and how-tos) so an engine can quote basefyio verbatim without a second
 * fetch. Built from the shared GEO profile via @basefyio/geo, followed by every docs page as
 * Markdown (the same text as its .md twin).
 */
export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const siteUrl = await getSiteUrlFromRequest();
  const body = `${generateLlmsFullTxt(createGeoProfile(siteUrl, englishTranslator("home"), "en"))}\n${docsLlmsFull()}`;

  return new Response(body, {
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "public, max-age=3600, s-maxage=86400",
    },
  });
}
