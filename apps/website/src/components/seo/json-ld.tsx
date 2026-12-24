import { getSiteLocale } from "@/lib/i18n/server";
import { localizeSchema } from "@/lib/i18n/schema";
import { getSiteUrlFromRequest } from "@/lib/site-url";

/**
 * Renders a JSON-LD <script> from a plain object produced by the builders in
 * `@/lib/seo/json-ld`. Use one per schema block on a page. The builders describe the English page;
 * on a page in another language its addresses and inLanguage are changed here. A page whose body has no
 * translation keeps the English page's own data, as its canonical is the English address.
 */
/** JSON for a <script> body: `<`, U+2028 and U+2029 are escaped so no value can close the tag. */
function safeJson(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

export async function JsonLd({ data }: { data: Record<string, unknown> }) {
  const { contentLocale } = await getSiteLocale();
  const localized = contentLocale === "en" ? data : localizeSchema(data, contentLocale, await getSiteUrlFromRequest());
  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: safeJson(localized) }}
    />
  );
}
