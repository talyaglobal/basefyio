import type { Metadata } from "next";
import type { ReactNode } from "react";
import { getTranslations } from "next-intl/server";
import { SiteShell } from "@/components/site-shell";
import { Breadcrumbs } from "@/components/seo/breadcrumbs";
import { NOTICE_VERSION } from "@/components/careers/form-model";
import { LegalLanguageNotice, legalTags } from "@/components/page/legal-parts";
import { CONTACT_EMAIL } from "@/components/site/nav";
import { getHeadTranslations } from "@/i18n/head-translations";
import { getOpenPostings } from "@/lib/platform-data";
import { buildMetadata } from "@/lib/seo/metadata";
import { bodyLanguage } from "@/lib/i18n/server";
import { getSiteUrlFromRequest } from "@/lib/site-url";
import { Container } from "@/ui/container";
import { Heading } from "@/ui/heading";
import { Link } from "@/ui/link";
import { Prose } from "@/ui/prose";
import { TurkishApplicantNotice } from "./turkish-notice";


export async function generateMetadata(): Promise<Metadata> {
  const t = await getHeadTranslations("legal.careersPrivacy.meta");
  return buildMetadata({ path: "/careers/privacy", title: t("title"), description: t("description") });
}

export default async function CareersPrivacyPage() {
  const [siteUrl, listing] = await Promise.all([getSiteUrlFromRequest(), getOpenPostings()]);
  const base = siteUrl.replace(/\/$/, "");

  const [body, frame, head, t] = await Promise.all([
    bodyLanguage("/careers/privacy"),
    getTranslations("careers"),
    getHeadTranslations("careers"),
    getHeadTranslations("legal.careersPrivacy"),
  ]);
  const rich = {
    ...legalTags,
    mail: (words: ReactNode) => <a href={`mailto:${CONTACT_EMAIL}`}>{words}</a>,
    turkish: (words: ReactNode) => <Link href="#tr">{words}</Link>,
  };

  return (
    <SiteShell closing={false} openRoles={listing?.items.length ?? 0}>
      <Container size="prose" {...body} className="py-10 md:py-14">
        <Breadcrumbs
          items={[
            { name: frame("common.breadcrumbHome"), schemaName: head("common.breadcrumbHome"), url: `${base}/` },
            { name: frame("meta.title"), schemaName: head("meta.title"), url: `${base}/careers` },
            { name: t("meta.title"), url: `${base}/careers/privacy`, language: body },
          ]}
        />
        <LegalLanguageNotice className="mb-6" notice={false} />
        <header className="mb-10 flex flex-col gap-3">
          <Heading level={1} size="site-h1">
            {t("meta.title")}
          </Heading>
          <p className="text-prose text-muted-foreground">{t.rich("intro.text", { ...rich, version: NOTICE_VERSION })}</p>
        </header>

        <Prose size="lg">
          <h2 id="controller">{t("controller.title")}</h2>
          <p>{t.rich("controller.text", { ...rich, email: CONTACT_EMAIL })}</p>

          <h2 id="data">{t("data.title")}</h2>
          <p>{t("data.text")}</p>
          <ul>
            <li>{t.rich("data.item1", rich)}</li>
            <li>{t.rich("data.item2", rich)}</li>
            <li>{t.rich("data.item3", rich)}</li>
            <li>{t.rich("data.item4", rich)}</li>
            <li>{t.rich("data.item5", rich)}</li>
          </ul>
          <p>{t("data.text2")}</p>

          <h2 id="purposes">{t("purposes.title")}</h2>
          <ul>
            <li>{t.rich("purposes.item1", rich)}</li>
            <li>{t.rich("purposes.item2", rich)}</li>
            <li>{t.rich("purposes.item3", rich)}</li>
          </ul>
          <p>{t("purposes.text")}</p>

          <h2 id="recipients">{t("recipients.title")}</h2>
          <p>{t("recipients.text")}</p>

          <h2 id="where">{t("where.title")}</h2>
          <p>{t("where.text")}</p>

          <h2 id="retention">{t("retention.title")}</h2>
          <ul>
            <li>{t.rich("retention.item1", rich)}</li>
            <li>{t.rich("retention.item2", rich)}</li>
            <li>{t.rich("retention.item3", rich)}</li>
          </ul>

          <h2 id="rights">{t("rights.title")}</h2>
          <p>{t.rich("rights.text", { ...rich, email: CONTACT_EMAIL })}</p>

          <h2 id="changes">{t("changes.title")}</h2>
          <p>{t("changes.text")}</p>
        </Prose>

        <hr className="my-12 border-border" />

        <TurkishApplicantNotice />
      </Container>
    </SiteShell>
  );
}
