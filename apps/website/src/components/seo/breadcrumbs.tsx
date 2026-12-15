import { breadcrumbSchema, type BreadcrumbItem } from "@/lib/seo/json-ld";
import { JsonLd } from "@/components/seo/json-ld";
import { Breadcrumb } from "@/ui/breadcrumb";

/**
 * Visible breadcrumb trail that also emits BreadcrumbList structured data.
 * Pass absolute URLs (resolved from the request origin) so the schema is valid.
 * The last item is rendered as the current page (no link).
 */
export function Breadcrumbs({ items }: { items: BreadcrumbItem[] }) {
  return (
    <>
      <JsonLd data={breadcrumbSchema(items)} />
      <Breadcrumb
        className="mb-6"
        items={items.map((item, i) => ({
          label: item.name,
          href: i === items.length - 1 ? undefined : new URL(item.url).pathname || "/",
        }))}
      />
    </>
  );
}
