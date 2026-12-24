import type { Metadata } from "next";
import { getHeadTranslations } from "@/i18n/head-translations";
import { SiteShell } from "@/components/site-shell";
import { buildMetadata } from "@/lib/seo/metadata";
import { formatDate } from "@/lib/i18n/dates";
import { bodyLanguage, getSiteLocale } from "@/lib/i18n/server";
import { CompanyBlock } from "@/components/page/company-block";
import { PageHeader, Measure } from "@/components/page/parts";
import { LegalLanguageNotice, legalTags } from "@/components/page/legal-parts";
import { Container } from "@/ui/container";
import { Prose } from "@/ui/prose";

const UPDATED = "2026-12-17";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getHeadTranslations("legal.terms.meta");
  return buildMetadata({ path: "/terms", title: t("title"), description: t("description") });
}

export default async function TermsPage() {
  // The language of the text, translated as a whole or not at all: never half a legal text in each language.
  const [body, { contentLocale }, legal, t] = await Promise.all([bodyLanguage("/terms"), getSiteLocale(), getHeadTranslations("legal"), getHeadTranslations("legal.terms")]);
  return (
    <SiteShell>
      <Container {...body} className="py-10 md:py-14">
        <LegalLanguageNotice className="mb-6" />
        <PageHeader title={t("meta.title")} meta={legal("updated", { date: formatDate(UPDATED, contentLocale) })} />

        <Measure>
        <Prose>
          <p>{t("intro.text")}</p>
          <CompanyBlock />

          <h2>{t("accounts.title")}</h2>
          <p>{t("accounts.text")}</p>

          <h2>{t("acceptableUse.title")}</h2>
          <ul>
            <li>{t("acceptableUse.item1")}</li>
            <li>{t("acceptableUse.item2")}</li>
            <li>{t("acceptableUse.item3")}</li>
            <li>{t("acceptableUse.item4")}</li>
          </ul>

          <h2>{t("billing.title")}</h2>
          <ul>
            <li>{t("billing.item1")}</li>
            <li>{t("billing.item2")}</li>
            <li>{t("billing.item3")}</li>
            <li>{t("billing.item4")}</li>
            <li>{t("billing.item5")}</li>
            <li>{t("billing.item6")}</li>
          </ul>

          <h2>{t("content.title")}</h2>
          <p>{t("content.text")}</p>

          <h2>{t("availability.title")}</h2>
          <p>{t("availability.text")}</p>

          <h2>{t("termination.title")}</h2>
          <p>{t("termination.text")}</p>

          <h2>{t("liability.title")}</h2>
          <p>{t("liability.text")}</p>

          <h2>{t("changes.title")}</h2>
          <p>{t("changes.text")}</p>

          <h2>{t("contact.title")}</h2>
          <p>{t.rich("contact.text", legalTags)}</p>

          <h2>{t("marketing.title")}</h2>
          <p>{t.rich("marketing.text", legalTags)}</p>

          <p className="text-body-sm text-muted-foreground">{t("marketing.text2")}</p>
        </Prose>
        </Measure>
      </Container>
    </SiteShell>
  );
}
