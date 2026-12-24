import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { SiteShell } from "@/components/site-shell";
import { JsonLd } from "@/components/seo/json-ld";
import { HubIntro } from "@/components/seo/hub-intro";
import { IndexList } from "@/components/page/parts";
import { HubHeader } from "@/components/page/hub-header";
import { buildMetadata } from "@/lib/seo/metadata";
import { itemListSchema } from "@/lib/seo/json-ld";
import { getPageTranslations } from "@/i18n/head-translations";
import { getSiteLocale, recordLanguage } from "@/lib/i18n/server";
import { localizeRecord } from "@/lib/i18n/translated-text";
import { getSiteUrlFromRequest } from "@/lib/site-url";
import { GUIDES } from "@/lib/content/guides";
import { Container } from "@/ui/container";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("content.guides.meta");
  return buildMetadata({ path: "/guides", title: t("title"), description: t("description") });
}

export default async function GuidesIndex() {
  const base = (await getSiteUrlFromRequest()).replace(/\/$/, "");
  const [t, startup, language, { locale }] = await Promise.all([
    getTranslations("content.guides"),
    getPageTranslations("guides", "best-backend-database-for-startups", "startupGuide"),
    recordLanguage(),
    getSiteLocale(),
  ]);
  const all = [
    { slug: "best-backend-database-for-startups", title: startup("title"), description: startup("summary") },
    ...GUIDES.map((g) => localizeRecord("guides", g, locale)),
  ];

  return (
    <SiteShell>
      <JsonLd
        data={itemListSchema(
          t("meta.name"),
          all.map((g) => ({ name: g.title, url: `${base}/guides/${g.slug}`, description: g.description })),
        )}
      />
      <Container className="py-10 md:py-14">
        <HubHeader title={t("meta.title")} lead={t("meta.description")} shot="sql" windowTitle={t("windowTitle")} shotAlt={t("shotAlt")} />

        <HubIntro
          base={base}
          path="/guides"
          name={t("meta.title")}
          description={t("meta.description")}
          paragraphs={[t("intro.scope"), t("intro.structure"), t("intro.updates")]}
          items={all.map((g) => ({ name: g.title, url: `${base}/guides/${g.slug}` }))}
        />
        <IndexList glyph="guides"
          items={all.map((g) => ({ href: `/guides/${g.slug}`, title: g.title, description: g.description, language: language(`/guides/${g.slug}`) }))}
        />
      </Container>
    </SiteShell>
  );
}
