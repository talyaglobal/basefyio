/**
 * Renders a JSON-LD <script> from a plain object produced by the builders in
 * `@/lib/seo/json-ld`. Use one per schema block on a page.
 */
/** JSON for a <script> body: `<`, U+2028 and U+2029 are escaped so no value can close the tag. */
function safeJson(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

export function JsonLd({ data }: { data: Record<string, unknown> }) {
  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: safeJson(data) }}
    />
  );
}
