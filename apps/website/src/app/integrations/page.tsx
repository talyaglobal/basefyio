import type { Metadata } from "next";
import { SiteShell } from "@/components/site-shell";
import { JsonLd } from "@/components/seo/json-ld";
import { HubIntro } from "@/components/seo/hub-intro";
import { IndexList } from "@/components/page/parts";
import { HubHeader } from "@/components/page/hub-header";
import { buildMetadata } from "@/lib/seo/metadata";
import { itemListSchema } from "@/lib/seo/json-ld";
import { getSiteUrlFromRequest } from "@/lib/site-url";
import { INTEGRATIONS } from "@/lib/content/integrations";
import { Container } from "@/ui/container";

const TITLE = "Integrations";
const DESCRIPTION =
  "Use basefyio with your stack — Next.js, React, Vue, SvelteKit, React Native, Node.js, and more. Database, auth, and storage via the basefyio-js SDK.";

export async function generateMetadata(): Promise<Metadata> {
  return buildMetadata({
    path: "/integrations",
    title: TITLE,
    description: DESCRIPTION,
    keywords: INTEGRATIONS.map((i) => `${i.name} backend`),
  });
}

export default async function IntegrationsIndex() {
  const base = (await getSiteUrlFromRequest()).replace(/\/$/, "");

  return (
    <SiteShell>
      <JsonLd
        data={itemListSchema(
          "basefyio Integrations",
          INTEGRATIONS.map((i) => ({
            name: i.name,
            url: `${base}/integrations/${i.slug}`,
            description: i.description,
          })),
        )}
      />
      <Container className="py-10 md:py-14">
        <HubHeader title={TITLE} lead={DESCRIPTION} shot="rest" windowTitle="REST API · sample project" shotAlt="The REST API explorer of a sample project" />

        <HubIntro
          base={base}
          path="/integrations"
          name="Integrations"
          description={DESCRIPTION}
          paragraphs={["Each guide shows how to use the basefyio-js SDK with one framework or runtime, from install to the first query.", "Every guide uses the same three steps: create a project, copy its URL and anon key, then call the REST API through the SDK.", "Pick your framework below. If yours is missing, the SDK works in any JavaScript or TypeScript runtime."]}
          items={INTEGRATIONS.map((i) => ({ name: i.title, url: `${base}/integrations/${i.slug}` }))}
        />

        <IndexList glyph="integrations"
          items={INTEGRATIONS.map((i) => ({
            href: `/integrations/${i.slug}`,
            title: i.name,
            meta: i.category,
            description: i.intro,
          }))}
        />
      </Container>
    </SiteShell>
  );
}
