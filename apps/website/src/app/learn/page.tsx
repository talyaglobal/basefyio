import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { SiteShell } from "@/components/site-shell";
import { JsonLd } from "@/components/seo/json-ld";
import { HubIntro } from "@/components/seo/hub-intro";
import { IndexList } from "@/components/page/parts";
import { HubHeader } from "@/components/page/hub-header";
import { buildMetadata } from "@/lib/seo/metadata";
import { itemListSchema } from "@/lib/seo/json-ld";
import { recordLanguage } from "@/lib/i18n/server";
import { getSiteUrlFromRequest } from "@/lib/site-url";
import { getTermsSorted } from "@/lib/content/glossary";
import { Container } from "@/ui/container";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("content.terms.meta");
  return buildMetadata({
    path: "/learn",
    title: t("title"),
    description: t("description"),
    keywords: ["backend glossary", "database terms", "api glossary"],
  });
}

export default async function LearnIndex() {
  const terms = getTermsSorted();
  const base = (await getSiteUrlFromRequest()).replace(/\/$/, "");
  const [t, language] = await Promise.all([getTranslations("content.terms"), recordLanguage()]);

  return (
    <SiteShell>
      <JsonLd
        data={itemListSchema(
          t("meta.name"),
          terms.map((term) => ({
            name: term.term,
            url: `${base}/learn/${term.slug}`,
            description: term.definition,
          })),
        )}
      />
      <Container className="py-10 md:py-14">
        <HubHeader title={t("meta.title")} lead={t("meta.description")} shot="overview" windowTitle={t("windowTitle")} shotAlt={t("shotAlt")} />

        <HubIntro
          base={base}
          path="/learn"
          name={t("meta.name")}
          description={t("meta.description")}
          paragraphs={[t("intro.scope"), t("intro.product"), t("intro.browse")]}
          items={terms.map((term) => ({ name: term.term, url: `${base}/learn/${term.slug}` }))}
        />

        <IndexList glyph="learn"
          items={terms.map((term) => ({
            href: `/learn/${term.slug}`,
            title: term.aka ? `${term.term} (${term.aka})` : term.term,
            description: term.definition,
            language: language(`/learn/${term.slug}`),
          }))}
        />
      </Container>
    </SiteShell>
  );
}
