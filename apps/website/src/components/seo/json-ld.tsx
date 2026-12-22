import { getSiteLocale } from "@/lib/i18n/server";
import { localizeSchema } from "@/lib/i18n/schema";
import { getSiteUrlFromRequest } from "@/lib/site-url";

/**
 * Renders a JSON-LD <script> from a plain object produced by the builders in
 * `@/lib/seo/json-ld`. Use one per schema block on a page. The builders describe the English page;
 * on a page in another language its addresses and inLanguage are changed here.
 */
/** JSON for a <script> body: `<`, U+2028 and U+2029 are escaped so no value can close the tag. */
function safeJson(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

export async function JsonLd({ data }: { data: Record<string, unknown> }) {
  const { locale } = await getSiteLocale();
  const localized = locale === "en" ? data : localizeSchema(data, locale, await getSiteUrlFromRequest());
  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: safeJson(localized) }}
    />
  );
}
