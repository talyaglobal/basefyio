import { getTranslations } from "next-intl/server";
import { getHeadTranslations } from "@/i18n/head-translations";
import type { TextLanguage } from "@/lib/i18n/text-language";
import { breadcrumbSchema, type BreadcrumbItem } from "@/lib/seo/json-ld";
import { JsonLd } from "@/components/seo/json-ld";
import { Breadcrumb } from "@/ui/breadcrumb";

/** `language`: the item is a page's own title and may be in English in a translated trail. */
type TrailItem = BreadcrumbItem & { language?: TextLanguage };

/**
 * Visible breadcrumb trail that also emits BreadcrumbList structured data.
 * Pass absolute URLs (resolved from the request origin) so the schema is valid.
 * The last item is rendered as the current page (no link).
 */
export function Breadcrumbs({ items }: { items: TrailItem[] }) {
  return (
    <>
      <JsonLd data={breadcrumbSchema(items)} />
      <Breadcrumb
        className="mb-6"
        items={items.map((item, i) => ({
          label: item.name,
          href: i === items.length - 1 ? undefined : new URL(item.url).pathname || "/",
          language: item.language,
        }))}
      />
    </>
  );
}

const SECTIONS = {
  blog: "/blog",
  changelog: "/changelog",
  compare: "/compare",
  guides: "/guides",
  integrations: "/integrations",
  useCases: "/use-cases",
  learn: "/learn",
} as const;

/** "Home / Compare": the start of the trail of a page inside a section. `base` is the site's origin. */
export async function sectionTrail(base: string, section: keyof typeof SECTIONS): Promise<TrailItem[]> {
  const [crumbs, pages, headCrumbs, headPages] = await Promise.all([
    getTranslations("content.breadcrumbs"),
    getTranslations("shell.nav.items"),
    getHeadTranslations("content.breadcrumbs"),
    getHeadTranslations("shell.nav.items"),
  ]);
  return [
    { name: crumbs("home"), schemaName: headCrumbs("home"), url: `${base}/` },
    {
      // The menu calls the glossary by another name than the trail does.
      name: section === "learn" ? crumbs("learn") : pages(`${section}.label`),
      schemaName: section === "learn" ? headCrumbs("learn") : headPages(`${section}.label`),
      url: `${base}${SECTIONS[section]}`,
    },
  ];
}
