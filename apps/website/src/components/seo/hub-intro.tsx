import { JsonLd } from "@/components/seo/json-ld";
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
      <section className="mb-10 space-y-3">
        <h2 className="text-2xl font-semibold tracking-tight">What you will find here</h2>
        {paragraphs.map((p) => (
          <p key={p} className="text-muted-foreground">{p}</p>
        ))}
      </section>
    </>
  );
}
