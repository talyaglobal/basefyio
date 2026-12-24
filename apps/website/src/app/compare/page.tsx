import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { SiteShell } from "@/components/site-shell";
import { JsonLd } from "@/components/seo/json-ld";
import { HubIntro } from "@/components/seo/hub-intro";
import { IndexList } from "@/components/page/parts";
import { HubHeader } from "@/components/page/hub-header";
import { buildMetadata } from "@/lib/seo/metadata";
import { itemListSchema } from "@/lib/seo/json-ld";
import { getSiteLocale, recordLanguage } from "@/lib/i18n/server";
import { localizeRecord } from "@/lib/i18n/translated-text";
import { getSiteUrlFromRequest } from "@/lib/site-url";
import { COMPARISONS } from "@/lib/content/comparisons";
import { aboutPlanArgs } from "@/lib/about-plan-args";
import { PLAN_DATA } from "@/lib/content/plan-facts";
import { Container } from "@/ui/container";
import { RecordText } from "@/ui/record-text";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("content.comparisons.meta");
  return buildMetadata({
    path: "/compare",
    title: t("title"),
    description: t("description"),
    keywords: COMPARISONS.map((c) => `basefyio vs ${c.competitor}`),
  });
}

export default async function CompareIndex() {
  const base = (await getSiteUrlFromRequest()).replace(/\/$/, "");
  const [t, compare, language] = await Promise.all([
    getTranslations("content.comparisons"),
    getTranslations("content.compare"),
    recordLanguage(),
  ]);
  const { locale } = await getSiteLocale();
  const comparisons = COMPARISONS.map((c) => localizeRecord("compare", c, locale));
  const { free, paid } = aboutPlanArgs(PLAN_DATA, locale);
  const plans = { projects: free.projects, databaseGb: free.databaseGb, price: paid.proPrice };

  return (
    <SiteShell>
      <JsonLd
        data={itemListSchema(
          t("meta.name"),
          comparisons.map((c) => ({
            name: c.title,
            url: `${base}/compare/${c.slug}`,
            description: c.description,
          })),
        )}
      />
      <Container className="py-10 md:py-14">
        <HubHeader title={t("meta.title")} lead={t("meta.description")} shot="overview" windowTitle={t("windowTitle")} shotAlt={t("shotAlt")} />

        <HubIntro
          base={base}
          path="/compare"
          name={t("meta.title")}
          description={t("meta.description")}
          paragraphs={[t("intro.scope"), t("intro.sources"), t("intro.plans", plans)]}
          items={comparisons.map((c) => ({ name: c.title, url: `${base}/compare/${c.slug}` }))}
        />

        <IndexList glyph="compare"
          items={comparisons.map((c) => ({
            href: `/compare/${c.slug}`,
            title: compare("versus", { competitor: c.competitor }),
            description: <RecordText language={language(`/compare/${c.slug}`)}>{c.intro}</RecordText>,
          }))}
        />
      </Container>
    </SiteShell>
  );
}
