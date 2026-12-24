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
import { USE_CASES, USE_CAPABILITY_LABEL } from "@/lib/content/use-cases";
import { Glyph } from "@/ui/glyph";
import { Container } from "@/ui/container";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("content.useCases.meta");
  return buildMetadata({
    path: "/use-cases",
    title: t("title"),
    description: t("description"),
    keywords: USE_CASES.map((u) => `backend for ${u.label}`),
  });
}

export default async function UseCasesIndex() {
  const base = (await getSiteUrlFromRequest()).replace(/\/$/, "");
  const [t, language] = await Promise.all([getTranslations("content.useCases"), recordLanguage()]);

  return (
    <SiteShell>
      <JsonLd
        data={itemListSchema(
          t("meta.name"),
          USE_CASES.map((u) => ({
            name: u.title,
            url: `${base}/use-cases/${u.slug}`,
            description: u.description,
          })),
        )}
      />
      <Container className="py-10 md:py-14">
        <HubHeader title={t("meta.title")} lead={t("meta.description")} shot="tables" windowTitle={t("windowTitle")} shotAlt={t("shotAlt")} />

        <HubIntro
          base={base}
          path="/use-cases"
          name={t("meta.title")}
          description={t("meta.description")}
          paragraphs={[t("intro.scope"), t("intro.blocks"), t("intro.start")]}
          items={USE_CASES.map((u) => ({ name: u.title, url: `${base}/use-cases/${u.slug}` }))}
        />

        <IndexList glyph="use-cases"
          items={USE_CASES.map((u) => ({
            href: `/use-cases/${u.slug}`,
            title: u.label,
            description: u.intro,
            language: language(`/use-cases/${u.slug}`),
            extra: (
              <ul className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-body-sm text-muted-foreground" aria-label={t("usesLabel")}>
                <li aria-hidden="true">{t("uses")}</li>
                {u.uses.map((c) => (
                  <li key={c} className="inline-flex items-center gap-1.5 text-foreground" {...language(`/use-cases/${u.slug}`)}>
                    <Glyph name={c} size={16} className="text-brand-text" />
                    {USE_CAPABILITY_LABEL[c]}
                  </li>
                ))}
              </ul>
            ),
          }))}
        />
      </Container>
    </SiteShell>
  );
}
