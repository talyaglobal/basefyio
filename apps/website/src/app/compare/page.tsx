import type { Metadata } from "next";
import { SiteShell } from "@/components/site-shell";
import { JsonLd } from "@/components/seo/json-ld";
import { HubIntro } from "@/components/seo/hub-intro";
import { IndexList } from "@/components/page/parts";
import { HubHeader } from "@/components/page/hub-header";
import { buildMetadata } from "@/lib/seo/metadata";
import { itemListSchema } from "@/lib/seo/json-ld";
import { getSiteUrlFromRequest } from "@/lib/site-url";
import { COMPARISONS } from "@/lib/content/comparisons";
import { PLAN } from "@/lib/content/plan-facts";
import { Container } from "@/ui/container";

const TITLE = "Compare basefyio";
const DESCRIPTION =
  "Honest comparisons of basefyio with other backend platforms — Supabase, Firebase, and more. See how the database backend stacks up on isolation, queries, and lock-in.";

export async function generateMetadata(): Promise<Metadata> {
  return buildMetadata({
    path: "/compare",
    title: TITLE,
    description: DESCRIPTION,
    keywords: COMPARISONS.map((c) => `basefyio vs ${c.competitor}`),
  });
}

export default async function CompareIndex() {
  const base = (await getSiteUrlFromRequest()).replace(/\/$/, "");

  return (
    <SiteShell>
      <JsonLd
        data={itemListSchema(
          "basefyio Comparisons",
          COMPARISONS.map((c) => ({
            name: c.title,
            url: `${base}/compare/${c.slug}`,
            description: c.description,
          })),
        )}
      />
      <Container className="py-10 md:py-14">
        <HubHeader title={TITLE} lead={DESCRIPTION} shot="overview" windowTitle="Project overview · sample project" shotAlt="The project overview of a sample project in the dashboard" />

        <HubIntro
          base={base}
          path="/compare"
          name="Compare basefyio"
          description={DESCRIPTION}
          paragraphs={["These pages compare basefyio with other backend platforms, one platform per page. Each page has a feature table, a short verdict, and a list of when the other platform is the better pick.", "Competitor details come from their public pages, with sources listed at the bottom of each comparison. Where basefyio is the weaker choice, the page says so.", `The Free plan of basefyio includes ${PLAN.free.projects} and a ${PLAN.free.database} per organization; Pro costs ${PLAN.pro.perMonth}.`]}
          items={COMPARISONS.map((c) => ({ name: c.title, url: `${base}/compare/${c.slug}` }))}
        />

        <IndexList glyph="compare"
          items={COMPARISONS.map((c) => ({
            href: `/compare/${c.slug}`,
            title: `basefyio vs. ${c.competitor}`,
            description: c.intro,
          }))}
        />
      </Container>
    </SiteShell>
  );
}
