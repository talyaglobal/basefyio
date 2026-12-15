import { GuidesArt } from "@/components/illustrations";
import type { Metadata } from "next";
import { SiteShell } from "@/components/site-shell";
import { JsonLd } from "@/components/seo/json-ld";
import { HubIntro } from "@/components/seo/hub-intro";
import { IndexList, PageHeader } from "@/components/page/parts";
import { buildMetadata } from "@/lib/seo/metadata";
import { itemListSchema } from "@/lib/seo/json-ld";
import { getSiteUrlFromRequest } from "@/lib/site-url";
import { getTermsSorted } from "@/lib/content/glossary";
import { Container } from "@/ui/container";

const TITLE = "Learn — Backend & database Glossary";
const DESCRIPTION =
  "Clear definitions of backend, database, and API concepts — REST, row-level security, multi-tenancy, OAuth, ACID, and more. The basefyio glossary.";

export async function generateMetadata(): Promise<Metadata> {
  return buildMetadata({
    path: "/learn",
    title: TITLE,
    description: DESCRIPTION,
    keywords: ["backend glossary", "database terms", "api glossary"],
  });
}

export default async function LearnIndex() {
  const terms = getTermsSorted();
  const base = (await getSiteUrlFromRequest()).replace(/\/$/, "");

  return (
    <SiteShell>
      <JsonLd
        data={itemListSchema(
          "basefyio Glossary",
          terms.map((t) => ({
            name: t.term,
            url: `${base}/learn/${t.slug}`,
            description: t.definition,
          })),
        )}
      />
      <Container className="py-10 md:py-14">
        <PageHeader art={GuidesArt} title={TITLE} lead={DESCRIPTION} />

        <HubIntro
          base={base}
          path="/learn"
          name="basefyio Glossary"
          description={DESCRIPTION}
          paragraphs={["This glossary defines backend, database and API terms in plain language. Each entry opens with a short summary you can quote on its own.", "Entries also show how the concept appears in basefyio, with the default plan limits where they apply.", "Browse alphabetically below, or follow the related terms at the bottom of any entry."]}
          items={terms.map((t) => ({ name: t.term, url: `${base}/learn/${t.slug}` }))}
        />

        <IndexList
          items={terms.map((t) => ({
            href: `/learn/${t.slug}`,
            title: t.aka ? `${t.term} (${t.aka})` : t.term,
            description: t.definition,
          }))}
        />
      </Container>
    </SiteShell>
  );
}
