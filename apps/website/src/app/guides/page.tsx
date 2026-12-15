import type { Metadata } from "next";
import { SiteShell } from "@/components/site-shell";
import { JsonLd } from "@/components/seo/json-ld";
import { HubIntro } from "@/components/seo/hub-intro";
import { IndexList } from "@/components/page/parts";
import { HubHeader } from "@/components/page/hub-header";
import { buildMetadata } from "@/lib/seo/metadata";
import { itemListSchema } from "@/lib/seo/json-ld";
import { getSiteUrlFromRequest } from "@/lib/site-url";
import { GUIDES, STATIC_GUIDES } from "@/lib/content/guides";
import { Container } from "@/ui/container";

const TITLE = "basefyio guides";
const DESCRIPTION =
  "Guides to choosing and running a backend: self-hosting, a database per project, recovery, realtime, AI search, security and moving from Supabase.";

export async function generateMetadata(): Promise<Metadata> {
  return buildMetadata({ path: "/guides", title: TITLE, description: DESCRIPTION });
}

export default async function GuidesIndex() {
  const base = (await getSiteUrlFromRequest()).replace(/\/$/, "");
  const all = [...STATIC_GUIDES, ...GUIDES];

  return (
    <SiteShell>
      <JsonLd
        data={itemListSchema(
          "basefyio guides",
          all.map((g) => ({ name: g.title, url: `${base}/guides/${g.slug}`, description: g.description })),
        )}
      />
      <Container className="py-10 md:py-14">
        <HubHeader title={TITLE} lead={DESCRIPTION} shot="sql" windowTitle="SQL editor · sample project" shotAlt="The SQL editor of a sample project in the dashboard" />

        <HubIntro
          base={base}
          path="/guides"
          name="basefyio guides"
          description={DESCRIPTION}
          paragraphs={["These guides answer practical questions about choosing and running a backend: which database software fits a small team, what to look for in self-hosting, and how recovery and security work.", "Each guide starts with a direct answer, then gives the reasoning, a comparison where it helps, and sources for claims about other products.", "Guides are dated and updated when the facts change."]}
          items={all.map((g) => ({ name: g.title, url: `${base}/guides/${g.slug}` }))}
        />
        <IndexList glyph="guides"
          items={all.map((g) => ({ href: `/guides/${g.slug}`, title: g.title, description: g.description }))}
        />
      </Container>
    </SiteShell>
  );
}
