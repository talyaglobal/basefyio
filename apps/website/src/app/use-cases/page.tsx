import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { SiteShell } from "@/components/site-shell";
import { JsonLd } from "@/components/seo/json-ld";
import { HubIntro } from "@/components/seo/hub-intro";
import { IndexList } from "@/components/page/parts";
import { HubHeader } from "@/components/page/hub-header";
import { buildMetadata } from "@/lib/seo/metadata";
import { itemListSchema } from "@/lib/seo/json-ld";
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
  const t = await getTranslations("content.useCases");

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
            extra: (
              <ul className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-body-sm text-muted-foreground" aria-label={t("usesLabel")}>
                <li aria-hidden="true">{t("uses")}</li>
                {u.uses.map((c) => (
                  <li key={c} className="inline-flex items-center gap-1.5 text-foreground">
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
