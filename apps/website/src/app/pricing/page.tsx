import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { EducationLine, PlanBasics } from "@/components/pricing/plan-basics";
import { PlanCards } from "@/components/pricing/plan-cards";
import { Button } from "@/ui/button";
import { PlanTable } from "@/components/pricing/plan-table";
import { TableFrame } from "@/components/pricing/table-frame";
import { JsonLd } from "@/components/seo/json-ld";
import { SiteShell } from "@/components/site-shell";
import { englishTranslator } from "@/i18n/english-translator";
import type { Translator } from "@/i18n/translator";
import { docsUrl } from "@/lib/public-hosts";
import {
  formatPlanBytes,
  formatPlanCount,
  formatPlanPrice,
  getPublicPlans,
  getPublicRates,
  type PlansReading,
} from "@/lib/platform-data";
import { buildMetadata } from "@/lib/seo/metadata";
import { getLaunchView } from "@/lib/launch-pricing";
import { ENTERPRISE } from "@/lib/content/plan-facts";
import { formatFigure, formatPercent, formatUsd, formatUsdRate } from "@/lib/i18n/numbers";
import { projectLimitQuote } from "@/lib/i18n/service-quote";
import { englishText } from "@/lib/i18n/text-language";
import type { LaunchView } from "@/lib/launch-pricing-core";
import {
  getPublicApiUrl,
  getSiteUrlFromRequest,
  signupUrl,
} from "@/lib/site-url";
import { Container } from "@/ui/container";
import { Heading } from "@/ui/heading";
import { InlineCode } from "@/ui/inline-code";
import { Lead } from "@/ui/lead";
import { Link } from "@/ui/link";
import { Accordion } from "@/ui/accordion";
import { Section } from "@/ui/section";
import { SectionHeading } from "@/ui/section-heading";
import { TBody, THead, Td, Th, Tr } from "@/ui/table";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("pricing.meta");
  return buildMetadata({
    path: "/pricing",
    title: t("title"),
    description: t("description"),
  });
}

/** What the Enterprise starting price includes, as message values (the user limit is not one: there is none). */
const { monthlyActiveUsers: _none, ...ENTERPRISE_LIMITS } = ENTERPRISE.limits;

/** What each limit counts, as the platform measures it (fact sheet: plans.limits-scope, limits.*). */
const WHAT_COUNTS = ["projects", "databaseSize", "fileStorage", "apiRequests", "bandwidth", "activeUsers", "members"] as const;

/** How often file storage is measured again, and the error of the active-user estimate. */
const STORAGE_HOURS = 6;
const ESTIMATE_ERROR_PERCENT = 0.8;

/** The education discount, the days a failed renewal may stay unpaid, and where limits are enforced. */
const EDUCATION_DISCOUNT_PERCENT = 90;
const FREEZE_AFTER_DAYS = 3;
const ENFORCEMENT_PERCENT = { first: 80, second: 100, third: 110 };
const ENFORCEMENT_STATUS = { rateStatus: "429", paymentStatus: "402" };

/** The billing terms, in order. */
const BILLING_TERMS = ["advance", "upgrade", "cancel", "card", "trial", "failed"] as const;

/**
 * English text inside a translated sentence is marked as English; on the English page it stays plain
 * text. The message types allow no element as a value, the formatter does.
 */
function quoted(text: string, locale: string): string {
  const mark = englishText(locale);
  return mark.lang ? (<span key="quoted" {...mark}>{text}</span> as unknown as string) : text;
}

function pricingFaqs(
  t: Translator<"pricing.faq">,
  pricing: Translator<"pricing">,
  reading: PlansReading | null,
  launch: LaunchView,
  locale: string,
): Array<{ question: string; answer: string }> {
  const usd = (n: number) => formatUsd(n, locale);
  const faqs: Array<{ question: string; answer: string }> = [];
  if (reading) {
    const free = reading.plans.find((p) => p.name === "free");
    const pro = reading.plans.find((p) => p.name === "pro");
    faqs.push({
      question: t("cost.question"),
      answer: t("cost.answer", {
        free: free ? "listed" : "unlisted",
        freePrice: free ? formatPlanPrice(free.priceMonthly, locale) : usd(0),
        count: free?.maxProjects ?? 0,
        projects: free ? formatPlanCount(free.maxProjects, pricing, locale) : "",
        database: free ? formatPlanBytes(free.maxDbSizeBytes, pricing, locale) : "",
        storage: free ? formatPlanBytes(free.maxStorageBytes, pricing, locale) : "",
        pro: pro ? (launch.active ? "launch" : "regular") : "unlisted",
        proPrice: pro ? usd(pro.priceMonthly / 100) : "",
        proRegular: usd(launch.proRegularUsd),
        launch: launch.active ? "active" : "over",
        enterprisePrice: usd(launch.enterpriseFromUsd),
        enterpriseRegular: usd(launch.enterpriseRegularFromUsd),
      }),
    });
  }
  faqs.push({
    question: t("enterprise.question"),
    answer: t("enterprise.answer", {
      price: usd(launch.enterpriseFromUsd),
      launch: launch.active ? "active" : "over",
      regular: usd(launch.enterpriseRegularFromUsd),
      ...ENTERPRISE_LIMITS,
    }),
  });
  faqs.push(
    { question: t("perProject.question"), answer: t("perProject.answer") },
    { question: t("overage.question"), answer: t("overage.answer") },
    { question: t("trial.question"), answer: t("trial.answer") },
    { question: t("education.question"), answer: t("education.answer", { discount: formatPercent(EDUCATION_DISCOUNT_PERCENT, locale) }) },
  );
  return faqs;
}

function productSchema(t: Translator<"pricing.meta">, base: string, reading: PlansReading, launch: LaunchView) {
  return {
    "@context": "https://schema.org",
    "@type": "Product",
    "@id": `${base}/pricing#product`,
    name: "basefyio",
    description: t("productDescription"),
    brand: { "@type": "Brand", name: "basefyio" },
    url: `${base}/pricing`,
    offers: [
      ...reading.plans.map((p) => ({
      "@type": "Offer",
      name: p.displayName,
      price: (p.priceMonthly / 100).toFixed(2),
      priceCurrency: "USD",
      url: `${base}/pricing`,
      availability: "https://schema.org/InStock",
      priceSpecification: {
        "@type": "UnitPriceSpecification",
        price: (p.priceMonthly / 100).toFixed(2),
        priceCurrency: "USD",
        unitText: "MONTH",
        referenceQuantity: {
          "@type": "QuantitativeValue",
          value: 1,
          unitCode: "MON",
        },
      },
    })),
      {
        "@type": "Offer",
        name: "Enterprise",
        description: t("enterpriseOffer", ENTERPRISE_LIMITS),
        price: launch.enterpriseFromUsd.toFixed(2),
        priceCurrency: "USD",
        url: `${base}/enterprise`,
        availability: "https://schema.org/InStock",
        priceSpecification: {
          "@type": "UnitPriceSpecification",
          name: t("enterprisePriceName"),
          minPrice: launch.enterpriseFromUsd.toFixed(2),
          priceCurrency: "USD",
          unitText: "MONTH",
          referenceQuantity: { "@type": "QuantitativeValue", value: 1, unitCode: "MON" },
        },
      },
    ],
  };
}

function faqPageSchema(faqs: Array<{ question: string; answer: string }>) {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: faqs.map((f) => ({
      "@type": "Question",
      name: f.question,
      acceptedAnswer: { "@type": "Answer", text: f.answer },
    })),
  };
}

export default async function PricingPage() {
  const [plans, rates, siteUrl, launch] = await Promise.all([
    getPublicPlans(),
    getPublicRates(),
    getSiteUrlFromRequest(),
    getLaunchView(),
  ]);
  const base = siteUrl.replace(/\/$/, "");
  const [t, meta, faq, modal, cards, code, locale] = await Promise.all([
    getTranslations("pricing"),
    getTranslations("pricing.meta"),
    getTranslations("pricing.faq"),
    getTranslations("enterprise.modal"),
    getTranslations("pricing.cards"),
    getTranslations("pricing.reach"),
    getLocale(),
  ]);
  const faqs = pricingFaqs(faq, t, plans, launch, locale);
  const free = plans?.plans.find((p) => p.name === "free");
  const freeProjects = free && free.maxProjects ? free.maxProjects : null;
  const ratesSource = {
    label: "GET /api/billing/rates",
    href: `${getPublicApiUrl()}/api/billing/rates`,
  };

  return (
    <SiteShell>
      {plans ? <JsonLd data={productSchema(meta, base, plans, launch)} /> : null}
      <JsonLd data={faqPageSchema(faqs)} />

      <Section
        id="plans"
        rule={false}
        spacing="default"
        className="pt-12 md:pt-20"
      >
        <Container className="flex flex-col gap-10 md:gap-12">
          <div className="flex flex-col gap-5">
            <Heading
              level={1}
              size="site-h1"
              className="max-w-[48rem] text-balance"
            >
              {t("meta.title")}
            </Heading>
            <Lead className="max-w-[44rem]">
              {t("hero.lead")}
            </Lead>
          </div>
          {plans ? (
            <PlanCards plans={plans.plans} launch={launch} />
          ) : (
            <div className="flex flex-col items-start gap-4">
              <p className="text-prose text-foreground">
                {t.rich("unavailable.body", {
                  link: (words) => <Link href={docsUrl("/docs/pricing-and-limits")}>{words}</Link>,
                })}
              </p>
              <div className="flex flex-wrap gap-3">
                <Button href={signupUrl("free")} variant="primary" size="lg">
                  {cards("start")}
                </Button>
                <Button href="/enterprise" variant="secondary" size="lg">
                  {modal("button")}
                </Button>
              </div>
            </div>
          )}
          <EducationLine className="text-balance text-center text-prose text-foreground" />
          <PlanBasics />
        </Container>
      </Section>

      {plans ? (
        <Section spacing="default">
          <Container className="flex flex-col gap-8">
            <SectionHeading title={t("table.title")} />
            <PlanTable reading={plans} />
          </Container>
        </Section>
      ) : null}

      <Section id="what-counts" spacing="default">
        <Container className="flex flex-col gap-8">
          <SectionHeading title={t("counts.title")} />
          <div className="max-w-3xl">
            <TableFrame
              caption={t("counts.caption")}
              minWidth="min-w-[32rem]"
              source={{
                label: t("counts.source"),
                href: docsUrl("/docs/pricing-and-limits"),
              }}
            >
              <THead>
                <Tr>
                  <Th>{t("counts.limitColumn")}</Th>
                  <Th>{t("counts.countsColumn")}</Th>
                </Tr>
              </THead>
              <TBody>
                {WHAT_COUNTS.map((key) => (
                  <Tr key={key}>
                    <Th scope="row" className="whitespace-nowrap align-top">
                      {t(`counts.${key}.limit`)}
                    </Th>
                    <Td className="align-top text-muted-foreground">
                      {t(`counts.${key}.counts`, { hours: STORAGE_HOURS, error: formatPercent(ESTIMATE_ERROR_PERCENT, locale) })}
                    </Td>
                  </Tr>
                ))}
              </TBody>
            </TableFrame>
          </div>
          <p className="max-w-3xl text-prose text-foreground">
            {t("counts.reset")}
          </p>
        </Container>
      </Section>

      <Section id="limits" spacing="default">
        <Container className="flex flex-col gap-8">
          <SectionHeading title={t("reach.title")} />
          <div className="flex max-w-3xl flex-col gap-4 text-prose text-foreground">
            <p>
              {freeProjects
                ? code.rich("addExample", {
                    status: ENFORCEMENT_STATUS.paymentStatus,
                    example: quoted(projectLimitQuote(englishTranslator("service"), freeProjects), locale),
                    code: (words) => <InlineCode>{words}</InlineCode>,
                  })
                : code.rich("add", {
                    status: ENFORCEMENT_STATUS.paymentStatus,
                    code: (words) => <InlineCode>{words}</InlineCode>,
                  })}
            </p>
            <p>
              {code.rich("measured", {
                first: formatPercent(ENFORCEMENT_PERCENT.first, locale),
                second: formatPercent(ENFORCEMENT_PERCENT.second, locale),
                third: formatPercent(ENFORCEMENT_PERCENT.third, locale),
                ...ENFORCEMENT_STATUS,
                code: (words) => <InlineCode>{words}</InlineCode>,
              })}
            </p>
            <p>{t("reach.keep")}</p>
          </div>
        </Container>
      </Section>

      <Section id="usage-rates" spacing="default">
        <Container className="flex flex-col gap-8">
          <SectionHeading title={t("rates.title")} />
          {rates ? (
            <>
              <p className="max-w-3xl text-prose text-foreground">
                {t("rates.intro")}
              </p>
              <div className="grid grid-cols-1 gap-8 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
                <TableFrame
                  caption={t("rates.usageCaption")}
                  source={ratesSource}
                  sourceDate={rates.readAt}
                >
                  <THead>
                    <Tr>
                      <Th>{t("rates.itemColumn")}</Th>
                      <Th numeric>{t("rates.rateColumn")}</Th>
                    </Tr>
                  </THead>
                  <TBody>
                    <Tr>
                      <Th scope="row">{t("rates.storage")}</Th>
                      <Td className="whitespace-nowrap text-right tabular-nums">
                        {t("rates.perGbMonth", { rate: formatUsdRate(rates.rates.diskUsdPerGbMonth, locale) })}
                      </Td>
                    </Tr>
                    <Tr>
                      <Th scope="row">{t("rates.egress")}</Th>
                      <Td className="whitespace-nowrap text-right tabular-nums">
                        {t("rates.perGb", { rate: formatUsdRate(rates.rates.egressUsdPerGb, locale) })}
                      </Td>
                    </Tr>
                    <Tr>
                      <Th scope="row">{t("rates.apiRequests")}</Th>
                      <Td className="whitespace-nowrap text-right tabular-nums">
                        {rates.rates.apiRequestsUsdPerMillion === 0
                          ? t("rates.included")
                          : t("rates.perMillion", { rate: formatUsdRate(rates.rates.apiRequestsUsdPerMillion, locale) })}
                      </Td>
                    </Tr>
                  </TBody>
                </TableFrame>
                <TableFrame
                  caption={t("rates.computeCaption")}
                  source={ratesSource}
                  sourceDate={rates.readAt}
                  minWidth="min-w-[32rem]"
                >
                  <THead>
                    <Tr>
                      <Th>{t("rates.sizeColumn")}</Th>
                      <Th numeric>vCPU</Th>
                      <Th numeric>{t("rates.memoryColumn")}</Th>
                      <Th numeric>{t("rates.perHourColumn")}</Th>
                      <Th numeric>{t("rates.perMonthColumn")}</Th>
                    </Tr>
                  </THead>
                  <TBody>
                    {rates.rates.computeTiers.map((tier) => (
                      <Tr key={tier.name}>
                        <Th scope="row">{tier.name}</Th>
                        <Td className="text-right tabular-nums">{formatFigure(tier.vcpu, locale)}</Td>
                        <Td className="whitespace-nowrap text-right tabular-nums">
                          {formatFigure(tier.memoryGb, locale)} GB
                        </Td>
                        <Td className="text-right tabular-nums">
                          {formatUsdRate(tier.hourlyUsd, locale)}
                        </Td>
                        <Td className="text-right tabular-nums">
                          {tier.monthlyUsd !== undefined
                            ? formatUsdRate(tier.monthlyUsd, locale)
                            : "—"}
                        </Td>
                      </Tr>
                    ))}
                  </TBody>
                </TableFrame>
              </div>
              <p className="max-w-3xl text-prose text-foreground">
                {t("rates.shared")}
              </p>
            </>
          ) : (
            <p className="text-prose text-foreground">
              {t("rates.unavailable")}
            </p>
          )}
        </Container>
      </Section>

      <Section id="billing" spacing="default">
        <Container className="flex flex-col gap-8">
          <SectionHeading title={t("billing.title")} />
          <ul className="max-w-3xl border-t border-border text-prose text-foreground">
            {BILLING_TERMS.map((term) => (
              <li key={term} className="border-b border-border py-3.5">
                {t(`billing.${term}`, { days: FREEZE_AFTER_DAYS })}
              </li>
            ))}
          </ul>
        </Container>
      </Section>

      <Section id="questions" spacing="default">
        <Container className="flex flex-col gap-8">
          <SectionHeading title={t("faq.title")} />
          <Accordion
            className="max-w-3xl"
            headingLevel={3}
            items={faqs.map((faq, i) => ({
              id: `q-${i + 1}`,
              title: faq.question,
              content: <p>{faq.answer}</p>,
            }))}
          />
        </Container>
      </Section>
    </SiteShell>
  );
}
