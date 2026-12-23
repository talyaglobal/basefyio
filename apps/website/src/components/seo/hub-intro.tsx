import { useTranslations } from "next-intl";
import { JsonLd } from "@/components/seo/json-ld";
import { Measure } from "@/components/page/parts";
import { Heading } from "@/ui/heading";
import { Prose } from "@/ui/prose";
import { collectionPageSchema, type ItemListEntry } from "@/lib/seo/json-ld";
import { GEO_PASS_UPDATED } from "@/lib/seo/dates";

/**
 * Explanatory intro for a hub (index) page plus its CollectionPage JSON-LD.
 * Short paragraphs, written to be quoted on their own.
 */
export function HubIntro({
  base,
  path,
  name,
  description,
  paragraphs,
  items,
}: {
  base: string;
  path: string;
  name: string;
  description: string;
  paragraphs: string[];
  items: ItemListEntry[];
}) {
  const t = useTranslations("content.hubIntro");
  return (
    <>
      <JsonLd
        data={collectionPageSchema({
          url: `${base}${path}`,
          name,
          description,
          siteUrl: base,
          dateModified: GEO_PASS_UPDATED,
          items,
        })}
      />
      <Measure className="mb-10">
        <Heading level={2} size="doc-h2" className="mb-3">
          {t("title")}
        </Heading>
        <Prose className="text-muted-foreground">
          {paragraphs.map((p) => (
            <p key={p}>{p}</p>
          ))}
        </Prose>
      </Measure>
    </>
  );
}
