import type { Metadata } from "next";
import { EducationLine, PlanBasics } from "@/components/pricing/plan-basics";
import { PlanCards } from "@/components/pricing/plan-cards";
import { Button } from "@/ui/button";
import { PlanTable } from "@/components/pricing/plan-table";
import { TableFrame } from "@/components/pricing/table-frame";
import { JsonLd } from "@/components/seo/json-ld";
import { SiteShell } from "@/components/site-shell";
import { docsUrl } from "@/lib/public-hosts";
import {
  formatPlanBytes,
  formatPlanCount,
  formatPlanPrice,
  formatUsdRate,
  getPublicPlans,
  getPublicRates,
  type PlansReading,
} from "@/lib/platform-data";
import { buildMetadata } from "@/lib/seo/metadata";
import { getLaunchView } from "@/lib/launch-pricing";
import { ENTERPRISE_LIMITS_PHRASE } from "@/lib/content/plan-facts";
import { costSentence, usd, type LaunchView } from "@/lib/launch-pricing-core";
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

const TITLE = "Pricing";
const DESCRIPTION =
  "basefyio plans and limits, read live from the plans endpoint: what each limit counts, what happens when you reach one, usage rates and billing.";

export async function generateMetadata(): Promise<Metadata> {
  return buildMetadata({
    path: "/pricing",
    title: TITLE,
    description: DESCRIPTION,
  });
}

/** What each limit counts, as the platform measures it (fact sheet: plans.limits-scope, limits.*). */
const WHAT_COUNTS: Array<{ limit: string; counts: string }> = [
  {
    limit: "Projects",
    counts:
      "Projects of the organization. Projects in the trash, deactivated projects and preview branches do not count.",
  },
  {
    limit: "Database size",
    counts:
      "The databases of all projects of the organization added together, measured every hour.",
  },
  {
    limit: "File storage",
    counts:
      "The files in all buckets of the organization added together. A finished upload counts at once; the total is measured again every 6 hours.",
  },
  {
    limit: "API requests",
    counts: "Requests to the projects of the organization, per calendar month.",
  },
  {
    limit: "Bandwidth",
    counts:
      "Outbound traffic: the bytes of the responses the API sends, per calendar month, file downloads through the API included. Uploads do not count.",
  },
  {
    limit: "Monthly active users",
    counts:
      "Distinct end users of the organization's projects who signed in, refreshed a session or called the API with their token in a calendar month. Counted with an estimate (about 0.8% error) that is recalculated every hour.",
  },
  {
    limit: "Team members",
    counts: "Members of the organization.",
  },
];

function pricingFaqs(
  reading: PlansReading | null,
  launch: LaunchView,
): Array<{ question: string; answer: string }> {
  const faqs: Array<{ question: string; answer: string }> = [];
  if (reading) {
    const free = reading.plans.find((p) => p.name === "free");
    const pro = reading.plans.find((p) => p.name === "pro");
    const freePart = free
      ? `Free ${formatPlanPrice(free.priceMonthly)} (${formatPlanCount(free.maxProjects)} projects, ${formatPlanBytes(free.maxDbSizeBytes)} database, ${formatPlanBytes(free.maxStorageBytes)} file storage)`
      : "Free $0";
    faqs.push({
      question: "How much does basefyio cost?",
      answer: `basefyio has three plans: ${costSentence(launch, freePart, pro ? pro.priceMonthly / 100 : null)}. Prices are in US dollars, exclude applicable taxes and are charged monthly; limits apply to the whole organization.`,
    });
  }
  faqs.push({
    question: "How is the Enterprise price set?",
    answer: `Enterprise starts at ${usd(launch.enterpriseFromUsd)} per month${launch.active ? ` (launch special price; the regular starting price is ${usd(launch.enterpriseRegularFromUsd)} per month)` : ""}. That includes ${ENTERPRISE_LIMITS_PHRASE}, and you can choose it right away. If your usage goes beyond these limits, the plan can be priced higher: you request an assessment, tell us what you run, and we quote the difference. Nothing is added to the bill automatically.`,
  });
  faqs.push(
    {
      question: "Do the limits apply per project?",
      answer:
        "No. Every limit applies to the whole organization: the database size and the file storage are the totals over all of its projects.",
    },
    {
      question: "Is usage above the plan added to the bill?",
      answer:
        "No. Every plan is charged at its monthly price, and Enterprise at its starting price unless we agreed a quote for higher limits. Database size, file storage, bandwidth and API requests are never added to the charge.",
    },
    {
      question: "Is there a free trial?",
      answer:
        "No. The Free plan is the plan without a cost, and it needs no card. A paid plan is charged from the day you choose it.",
    },
    {
      question: "Is there a discount for education?",
      answer:
        "Yes. An organization gets 90% off the Pro plan's monthly price once its owner verifies an academic e-mail address with a code sent to it.",
    },
  );
  return faqs;
}

function productSchema(base: string, reading: PlansReading, launch: LaunchView) {
  return {
    "@context": "https://schema.org",
    "@type": "Product",
    "@id": `${base}/pricing#product`,
    name: "basefyio",
    description:
      "Backend platform: its own SQL database per project, auth, storage, realtime and a REST API.",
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
        description: `Starting price. Includes ${ENTERPRISE_LIMITS_PHRASE}; higher limits are quoted.`,
        price: launch.enterpriseFromUsd.toFixed(2),
        priceCurrency: "USD",
        url: `${base}/enterprise`,
        availability: "https://schema.org/InStock",
        priceSpecification: {
          "@type": "UnitPriceSpecification",
          name: "Starting price per month",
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
  const faqs = pricingFaqs(plans, launch);
  const free = plans?.plans.find((p) => p.name === "free");
  const freeProjects = free && free.maxProjects ? free.maxProjects : null;
  const ratesSource = {
    label: "GET /api/billing/rates",
    href: `${getPublicApiUrl()}/api/billing/rates`,
  };

  return (
    <SiteShell>
      {plans ? <JsonLd data={productSchema(base, plans, launch)} /> : null}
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
              Pricing
            </Heading>
            <Lead className="max-w-[44rem]">
              A clear monthly price and clear limits for your whole
              organization. Start free, move up when you grow. Usage beyond a
              limit is never added to the bill.
            </Lead>
          </div>
          {plans ? (
            <PlanCards plans={plans.plans} launch={launch} />
          ) : (
            <div className="flex flex-col items-start gap-4">
              <p className="text-prose text-foreground">
                Plans are not available right now. Try again in a minute, or
                read the limits in the{" "}
                <Link href={docsUrl("/docs/pricing-and-limits")}>docs</Link>.
              </p>
              <div className="flex flex-wrap gap-3">
                <Button href={signupUrl("free")} variant="primary" size="lg">
                  Start a project
                </Button>
                <Button href="/enterprise" variant="secondary" size="lg">
                  Request an assessment
                </Button>
              </div>
            </div>
          )}
          <EducationLine className="text-balance text-center text-prose text-foreground lg:whitespace-nowrap" />
          <PlanBasics />
        </Container>
      </Section>

      {plans ? (
        <Section spacing="default">
          <Container className="flex flex-col gap-8">
            <SectionHeading title="Plans and their limits" />
            <PlanTable reading={plans} />
          </Container>
        </Section>
      ) : null}

      <Section id="what-counts" spacing="default">
        <Container className="flex flex-col gap-8">
          <SectionHeading title="What counts" />
          <div className="max-w-3xl">
            <TableFrame
              caption="How each limit is measured"
              minWidth="min-w-[32rem]"
              source={{
                label: "Pricing and limits, in the docs",
                href: docsUrl("/docs/pricing-and-limits"),
              }}
            >
              <THead>
                <Tr>
                  <Th>Limit</Th>
                  <Th>What counts</Th>
                </Tr>
              </THead>
              <TBody>
                {WHAT_COUNTS.map((row) => (
                  <Tr key={row.limit}>
                    <Th scope="row" className="whitespace-nowrap align-top">
                      {row.limit}
                    </Th>
                    <Td className="align-top text-muted-foreground">
                      {row.counts}
                    </Td>
                  </Tr>
                ))}
              </TBody>
            </TableFrame>
          </div>
          <p className="max-w-3xl text-prose text-foreground">
            Monthly counters (API requests, bandwidth, monthly active users) start
            again at 00:00 UTC on the 1st of each month.
          </p>
        </Container>
      </Section>

      <Section id="limits" spacing="default">
        <Container className="flex flex-col gap-8">
          <SectionHeading title="When you reach a limit" />
          <div className="flex max-w-3xl flex-col gap-4 text-prose text-foreground">
            <p>
              Projects, team members and file storage are checked when you add
              one. A new project, an invitation or an upload that would go past
              the limit is refused with HTTP <InlineCode>402</InlineCode> and a
              message that names the limit and the plan
              {freeProjects
                ? `, for example: “You have reached the maximum of ${freeProjects} projects on the Free plan. Please upgrade to create more projects.”`
                : "."}
            </p>
            <p>
              API requests, bandwidth, monthly active users and database size are
              measured continuously. For each of the four the platform has an
              enforcement setting. While it is set to warn, nothing is refused
              and the usage beyond the limit shows in Billing. Where it is set
              to enforce, the organization&apos;s owners get an e-mail at 80%
              and at 100% of the limit, and only past 110% is anything refused:
              requests with HTTP <InlineCode>429</InlineCode> until the 1st of
              the next month (API requests, bandwidth), new sign-ups with{" "}
              <InlineCode>402</InlineCode> while existing users can still sign
              in (monthly active users), and writes that add data with{" "}
              <InlineCode>402</InlineCode> while reads and deletes keep working
              (database size).
            </p>
            <p>
              Nothing is deleted when you pass a limit. To move to a smaller
              plan, the organization first has to fit its projects, members,
              file storage and database size.
            </p>
          </div>
        </Container>
      </Section>

      <Section id="usage-rates" spacing="default">
        <Container className="flex flex-col gap-8">
          <SectionHeading title="Usage rates" />
          {rates ? (
            <>
              <p className="max-w-3xl text-prose text-foreground">
                These rates feed the cost estimate per project in Billing. They
                are an estimate only and are not charged on top of the plan.
              </p>
              <div className="grid grid-cols-1 gap-8 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
                <TableFrame
                  caption="Storage, egress and requests"
                  source={ratesSource}
                  sourceDate={rates.readAt}
                >
                  <THead>
                    <Tr>
                      <Th>Item</Th>
                      <Th numeric>Rate</Th>
                    </Tr>
                  </THead>
                  <TBody>
                    <Tr>
                      <Th scope="row">Database and file storage</Th>
                      <Td className="whitespace-nowrap text-right tabular-nums">
                        {formatUsdRate(rates.rates.diskUsdPerGbMonth)} per
                        GB-month
                      </Td>
                    </Tr>
                    <Tr>
                      <Th scope="row">Egress</Th>
                      <Td className="whitespace-nowrap text-right tabular-nums">
                        {formatUsdRate(rates.rates.egressUsdPerGb)} per GB
                      </Td>
                    </Tr>
                    <Tr>
                      <Th scope="row">API requests</Th>
                      <Td className="whitespace-nowrap text-right tabular-nums">
                        {rates.rates.apiRequestsUsdPerMillion === 0
                          ? "Included"
                          : `${formatUsdRate(rates.rates.apiRequestsUsdPerMillion)} per million`}
                      </Td>
                    </Tr>
                  </TBody>
                </TableFrame>
                <TableFrame
                  caption="Planned dedicated compute sizes"
                  source={ratesSource}
                  sourceDate={rates.readAt}
                  minWidth="min-w-[32rem]"
                >
                  <THead>
                    <Tr>
                      <Th>Size</Th>
                      <Th numeric>vCPU</Th>
                      <Th numeric>Memory</Th>
                      <Th numeric>Per hour</Th>
                      <Th numeric>Per month</Th>
                    </Tr>
                  </THead>
                  <TBody>
                    {rates.rates.computeTiers.map((t) => (
                      <Tr key={t.name}>
                        <Th scope="row">{t.name}</Th>
                        <Td className="text-right tabular-nums">{t.vcpu}</Td>
                        <Td className="whitespace-nowrap text-right tabular-nums">
                          {t.memoryGb} GB
                        </Td>
                        <Td className="text-right tabular-nums">
                          {formatUsdRate(t.hourlyUsd)}
                        </Td>
                        <Td className="text-right tabular-nums">
                          {t.monthlyUsd !== undefined
                            ? formatUsdRate(t.monthlyUsd)
                            : "—"}
                        </Td>
                      </Tr>
                    ))}
                  </TBody>
                </TableFrame>
              </div>
              <p className="max-w-3xl text-prose text-foreground">
                Today every project runs on the shared database server, and no
                CPU or memory is reserved for a single project. The dedicated
                sizes above are planned and cannot be selected yet.
              </p>
            </>
          ) : (
            <p className="text-prose text-foreground">
              The usage rates are not available right now.
            </p>
          )}
        </Container>
      </Section>

      <Section id="billing" spacing="default">
        <Container className="flex flex-col gap-8">
          <SectionHeading title="Billing" />
          <ul className="max-w-3xl border-t border-border text-prose text-foreground">
            {[
              "Plans are charged at their monthly price, in US dollars, in advance. Prices exclude applicable taxes. Enterprise limits above the starting limits are billed as agreed in a quote.",
              "Moving to a higher plan is charged at once, with credit for the unused part of the current period (pro rata).",
              "Cancel any time in Dashboard > Billing. A cancellation, or a move to a cheaper plan or to Free, takes effect at the end of the paid period. Moving to Free also needs any open balance paid first.",
              "A paid plan keeps a card on file. The Free plan needs no card.",
              "There is no free trial: the Free plan is the plan without a cost.",
              "If a renewal payment fails and is still unpaid after 3 days, the organization\u2019s account is frozen until the payment goes through.",
            ].map((line) => (
              <li key={line} className="border-b border-border py-3.5">
                {line}
              </li>
            ))}
          </ul>
        </Container>
      </Section>

      <Section id="questions" spacing="default">
        <Container className="flex flex-col gap-8">
          <SectionHeading title="Questions" />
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
