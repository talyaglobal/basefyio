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
  const base = (await getSiteUrlFromRequest()).replace(/\/$/, "");
  const [t, language, { locale }] = await Promise.all([getTranslations("content.terms"), recordLanguage(), getSiteLocale()]);
  // In the order of the names as shown: the English order says nothing in another language.
  const terms = getTermsSorted().map((term) => localizeRecord("learn", term, locale));
  if (locale !== "en") terms.sort((a, b) => a.term.localeCompare(b.term, locale));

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
