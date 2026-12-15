import { FlowsArt } from "@/components/illustrations";
import type { Metadata } from "next";
import { SiteShell } from "@/components/site-shell";
import { JsonLd } from "@/components/seo/json-ld";
import { HubIntro } from "@/components/seo/hub-intro";
import { IndexList, PageHeader } from "@/components/page/parts";
import { buildMetadata } from "@/lib/seo/metadata";
import { itemListSchema } from "@/lib/seo/json-ld";
import { getSiteUrlFromRequest } from "@/lib/site-url";
import { USE_CASES } from "@/lib/content/use-cases";
import { Container } from "@/ui/container";

const TITLE = "Use Cases";
const DESCRIPTION =
  "See what teams build on basefyio — SaaS platforms, mobile app backends, internal tools, and more. Database, auth, storage, and a REST API for every kind of product.";

export async function generateMetadata(): Promise<Metadata> {
  return buildMetadata({
    path: "/use-cases",
    title: TITLE,
    description: DESCRIPTION,
    keywords: USE_CASES.map((u) => `backend for ${u.label}`),
  });
}

export default async function UseCasesIndex() {
  const base = (await getSiteUrlFromRequest()).replace(/\/$/, "");

  return (
    <SiteShell>
      <JsonLd
        data={itemListSchema(
          "basefyio Use Cases",
          USE_CASES.map((u) => ({
            name: u.title,
            url: `${base}/use-cases/${u.slug}`,
            description: u.description,
          })),
        )}
      />
      <Container className="py-10 md:py-14">
        <PageHeader art={FlowsArt} title={TITLE} lead={DESCRIPTION} />

        <HubIntro
          base={base}
          path="/use-cases"
          name="Use Cases"
          description={DESCRIPTION}
          paragraphs={["These pages describe what teams build on basefyio, grouped by type of application, and which features each one relies on.", "Every project gets its own SQL database, authentication realm, file storage and REST API, so the same building blocks cover most use cases.", "Start with the use case closest to your product, then follow its links to the docs."]}
          items={USE_CASES.map((u) => ({ name: u.title, url: `${base}/use-cases/${u.slug}` }))}
        />

        <IndexList
          items={USE_CASES.map((u) => ({ href: `/use-cases/${u.slug}`, title: u.label, description: u.intro }))}
        />
      </Container>
    </SiteShell>
  );
}
