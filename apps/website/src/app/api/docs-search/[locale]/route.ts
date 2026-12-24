import { LOCALE_CODES } from "@basefyio/i18n";
import { NextResponse } from "next/server";
import { docsSearchRecords } from "@/lib/docs/source";

/*
 * The docs search index of one language (English is /api/docs-search). The language is in the address, not in a
 * header or a cookie, so an answer can be kept by anyone without reaching a reader of another language.
 */
export const dynamic = "force-static";
export const dynamicParams = false;

export function generateStaticParams() {
  return LOCALE_CODES.filter((locale) => locale !== "en").map((locale) => ({ locale }));
}

export async function GET(_request: Request, { params }: { params: Promise<{ locale: string }> }) {
  return NextResponse.json(
    { records: await docsSearchRecords((await params).locale) },
    { headers: { "cache-control": "public, max-age=300, s-maxage=300" } },
  );
}
