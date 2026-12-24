import type { Metadata } from "next";
import { getHeadTranslations } from "@/i18n/head-translations";
import { SiteShell } from "@/components/site-shell";
import { PageHeader, Measure } from "@/components/page/parts";
import { buildMetadata } from "@/lib/seo/metadata";
import { formatDate } from "@/lib/i18n/dates";
import { bodyLanguage, getSiteLocale } from "@/lib/i18n/server";
import { SUBPROCESSORS, SUBPROCESSORS_UPDATED } from "@/lib/subprocessors";
import { LegalLanguageNotice, legalTags } from "@/components/page/legal-parts";
import { Container } from "@/ui/container";
import { Prose } from "@/ui/prose";
import { Table, TBody, THead, Td, Th, Tr } from "@/ui/table";


export async function generateMetadata(): Promise<Metadata> {
  const t = await getHeadTranslations("legal.subprocessors.meta");
  return buildMetadata({ path: "/subprocessors", title: t("title"), description: t("description") });
}

export default async function SubprocessorsPage() {
  // The language of the text, translated as a whole or not at all: never half a legal text in each language.
  const [body, { contentLocale }, legal, t] = await Promise.all([bodyLanguage("/subprocessors"), getSiteLocale(), getHeadTranslations("legal"), getHeadTranslations("legal.subprocessors")]);
  return (
    <SiteShell>
      <Container {...body} className="py-10 md:py-14">
        <LegalLanguageNotice className="mb-6" />
        <PageHeader title={t("meta.title")} meta={legal("updated", { date: formatDate(SUBPROCESSORS_UPDATED, contentLocale) })} />

        <Measure className="max-w-none">
          <Prose className="max-w-[45rem]">
            <p>{t.rich("text", legalTags)}</p>
          </Prose>
          <div className="mt-8">
            <Table caption={t("caption")} density="prose">
              <THead>
                <Tr>
                  <Th>{t("columns.provider")}</Th>
                  <Th>{t("columns.purpose")}</Th>
                  <Th>{t("columns.data")}</Th>
                </Tr>
              </THead>
              <TBody>
                {SUBPROCESSORS.map((p) => (
                  <Tr key={p}>
                    <Th scope="row" className="whitespace-nowrap">
                      {t(`providers.${p}.name`)}
                    </Th>
                    <Td>{t(`providers.${p}.purpose`)}</Td>
                    <Td className="text-muted-foreground">{t(`providers.${p}.data`)}</Td>
                  </Tr>
                ))}
              </TBody>
            </Table>
          </div>
          <Prose className="mt-8 max-w-[45rem]">
            <p>{t.rich("contact", legalTags)}</p>
          </Prose>
        </Measure>
      </Container>
    </SiteShell>
  );
}
