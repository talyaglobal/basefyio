import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { SiteShell } from "@/components/site-shell";
import { Breadcrumbs } from "@/components/seo/breadcrumbs";
import { JsonLd } from "@/components/seo/json-ld";
import { ClientMessages } from "@/components/i18n/client-messages";
import { Block, Measure, PageHeader } from "@/components/page/parts";
import { enterpriseStartingLimits } from "@/components/pricing/plan-cards";
import { InquiryForm } from "@/components/enterprise/inquiry-form";
import { CONTACT_EMAIL } from "@/components/site/nav";
import { ENTERPRISE } from "@/lib/content/plan-facts";
import { getLaunchView } from "@/lib/launch-pricing";
import { formatUsd } from "@/lib/i18n/numbers";
import { buildMetadata } from "@/lib/seo/metadata";
import { getPublicApiUrl, getSiteUrlFromRequest, signupUrl } from "@/lib/site-url";
import { Button } from "@/ui/button";
import { Container } from "@/ui/container";
import { Link } from "@/ui/link";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("enterprise.meta");
  return buildMetadata({ path: "/enterprise", title: t("title"), description: t("description") });
}

/** What Enterprise adds beside its limits (entitlement.service.ts, default-plans.ts features). */
const EXTRAS = ["everythingPro", "support"] as const;

/** The enterprise plan: the limits it starts with, how the price is set, then the assessment form for more. */
export default async function EnterprisePage() {
  const [siteUrl, launch] = await Promise.all([getSiteUrlFromRequest(), getLaunchView()]);
  const base = siteUrl.replace(/\/$/, "");
  const url = `${base}/enterprise`;
  const [t, pricing, limitNames, locale] = await Promise.all([
    getTranslations("enterprise"),
    getTranslations("pricing"),
    getTranslations("pricing.limitNames"),
    getLocale(),
  ]);
  const from = formatUsd(launch.enterpriseFromUsd, locale);
  const included = [
    ...enterpriseStartingLimits(pricing, locale).map(([name, value]) => ({ key: name, line: t("includes.limit", { name: limitNames(name), value }) })),
    ...EXTRAS.map((key) => ({ key, line: t(`includes.${key}`) })),
  ];

  return (
    <SiteShell closing={false}>
      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@type": "WebPage",
          "@id": `${url}#webpage`,
          url,
          name: t("meta.schemaName"),
          description: t("meta.description"),
          isPartOf: { "@id": `${base}/#website` },
        }}
      />
      <Container className="py-10 md:py-14">
        <Breadcrumbs
          items={[
            { name: t("page.breadcrumbHome"), url: `${base}/` },
            { name: pricing("meta.title"), url: `${base}/pricing` },
            { name: t("meta.title"), url },
          ]}
        />
        <PageHeader
          title={t("meta.title")}
          lead={t("page.lead", { price: from })}
        />

        <Block title={t("includes.title")} first>
          <Measure>
            <ul className="flex flex-col border-t border-border text-prose text-foreground">
              {included.map(({ key, line }) => (
                <li key={key} className="border-b border-border py-3">
                  {line}
                </li>
              ))}
            </ul>
            <p className="mt-4 text-prose text-muted-foreground">
              {t("includes.note")}
            </p>
            <Button href={signupUrl("enterprise")} variant="primary" size="lg" className="mt-6">
              {pricing("cards.choose", { plan: ENTERPRISE.name })}
            </Button>
          </Measure>
        </Block>

        <Block title={t("price.title")}>
          <Measure>
            <div className="flex flex-col gap-4 text-prose text-foreground">
              <p>
                {launch.active
                  ? t("price.startsLaunch", { price: from, regular: formatUsd(launch.enterpriseRegularFromUsd, locale) })
                  : t("price.starts", { price: from })}
              </p>
              <p>{t("price.higher")}</p>
              <p>{t.rich("price.currency", { link: (words) => <Link href="/pricing">{words}</Link> })}</p>
            </div>
          </Measure>
        </Block>

        <Block title={t("assessment.title")} id="assessment">
          <Measure>
            <ClientMessages paths={["ui.field", "ui.errorSummary", "ui.countedTextarea", "enterprise.form"]}>
              <InquiryForm apiUrl={getPublicApiUrl()} contactEmail={CONTACT_EMAIL} />
            </ClientMessages>
          </Measure>
        </Block>
      </Container>
    </SiteShell>
  );
}
