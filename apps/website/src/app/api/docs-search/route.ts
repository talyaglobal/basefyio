import { NextResponse } from "next/server";
import { docsSearchRecords } from "@/lib/docs/source";

/*
 * The docs search index: one record per page section, built at build time from the docs
 * content. The search dialog fetches it once and searches in the browser; no other service.
 */
export const dynamic = "force-static";

export async function GET() {
  return NextResponse.json(
    { records: await docsSearchRecords() },
    { headers: { "cache-control": "public, max-age=300, s-maxage=300" } },
  );
}
