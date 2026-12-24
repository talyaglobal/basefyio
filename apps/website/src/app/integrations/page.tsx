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
import { INTEGRATIONS } from "@/lib/content/integrations";
import { Container } from "@/ui/container";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("content.integrations.meta");
  return buildMetadata({
    path: "/integrations",
    title: t("title"),
    description: t("description"),
    keywords: INTEGRATIONS.map((i) => `${i.name} backend`),
  });
}

export default async function IntegrationsIndex() {
  const base = (await getSiteUrlFromRequest()).replace(/\/$/, "");
  const [t, language] = await Promise.all([getTranslations("content.integrations"), recordLanguage()]);

  return (
    <SiteShell>
      <JsonLd
        data={itemListSchema(
          t("meta.name"),
          INTEGRATIONS.map((i) => ({
            name: i.name,
            url: `${base}/integrations/${i.slug}`,
            description: i.description,
          })),
        )}
      />
      <Container className="py-10 md:py-14">
        <HubHeader title={t("meta.title")} lead={t("meta.description")} shot="rest" windowTitle={t("windowTitle")} shotAlt={t("shotAlt")} />

        <HubIntro
          base={base}
          path="/integrations"
          name={t("meta.title")}
          description={t("meta.description")}
          paragraphs={[t("intro.scope"), t("intro.steps"), t("intro.choose")]}
          items={INTEGRATIONS.map((i) => ({ name: i.title, url: `${base}/integrations/${i.slug}` }))}
        />

        <IndexList glyph="integrations"
          items={INTEGRATIONS.map((i) => ({
            href: `/integrations/${i.slug}`,
            title: i.name,
            meta: i.category,
            description: i.intro,
            language: language(`/integrations/${i.slug}`),
          }))}
        />
      </Container>
    </SiteShell>
  );
}
